//! 原生壳的诊断日志（进程内环形缓冲 + 落盘）。
//!
//! 为什么要有它：真机上出问题，我拿不到 logcat，用户也只能拍照。
//! 所以把「桥被调了什么、带什么参数、回了什么、耗时多少」「会话聚合走到哪一步、
//! 每台机器哪条线失败、失败原因」都记下来，App 里点「日志」就能看，也能复制发出来。
//!
//! 设计约束：
//!
//! - **不许 panic**：发布档 `panic = "abort"`，这里面一次 `unwrap` 就能带走 App。
//! - **不许阻塞主线程**：只做内存 push 与一次小文件 append，不做网络、不拿大锁。
//! - 环形缓冲封顶 [`CAP`] 行，超出丢最旧的：真机上跑一天也不该把内存吃光。

use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::sync::atomic::{AtomicI32, Ordering};
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

/// 日志等级。前端（ipc-fetch 等）经桥上报时也走这套，日志页据此分色与筛选。
/// 等级名与 Kotlin `LogView`、`app/src/ipc-fetch.js` 保持一致，守卫测试会钉住。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Level {
    Info,
    Warn,
    Error,
}

impl Level {
    /// 从字符串解析，非法值一律当 Info（日志不能因为拼错等级就丢掉）。
    pub fn parse(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "warn" | "warning" => Level::Warn,
            "error" | "err" => Level::Error,
            _ => Level::Info,
        }
    }

    /// 日志行里的方括号标签，日志页按它识别颜色与筛选。
    pub fn tag(self) -> &'static str {
        match self {
            Level::Info => "INFO",
            Level::Warn => "WARN",
            Level::Error => "ERROR",
        }
    }
}

/// 内存里留多少行。日志页只显示最近一批，早期内容落盘可查。
const CAP: usize = 600;
/// 落盘文件超过这个字节数就从头重写，避免无限长。
const FILE_CAP: u64 = 512 * 1024;
/// 冷启动时从文件里装回多少行旧尾巴——只为了让人看得见上次崩在哪，不必全量。
const OLD_TAIL_LINES: usize = 120;

static LINES: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());
static FILE: OnceLock<PathBuf> = OnceLock::new();
/// 崩溃记录的独立文件：和诊断日志同一个目录，但只收 panic。
/// Kotlin 的未捕获异常也写这一份（`CrashLog.kt`），两个来源合并成一条时间线。
static CRASH_FILE: OnceLock<PathBuf> = OnceLock::new();

/// 把日志文件放到固定的数据目录下。`install` 里调一次。
pub fn attach(app: &tauri::AppHandle) {
    use tauri::Manager;
    let Ok(dir) = app.path().app_data_dir() else { return };
    let _ = fs::create_dir_all(&dir);
    let path = dir.join("pocket-log.txt");
    // Android 上 `app_data_dir()` 是包根目录（`pocket-log.txt` 就落在那里），
    // 而 Kotlin 的 `filesDir` 是 `files/` 子目录；崩溃记录两边必须指向同一个文件。
    #[cfg(target_os = "android")]
    let crash = dir.join("files").join("crash.txt");
    #[cfg(not(target_os = "android"))]
    let crash = dir.join("crash.txt");
    let _ = CRASH_FILE.set(crash);
    let _ = FILE.set(path.clone());
    // 本进程在 attach 之前写过的行（桥调用、别的子系统）只在内存里：那一刻 FILE 还没设，
    // 落盘是空转。它们比文件里的旧尾巴新，合并顺序必须是「旧尾巴 → 本进程前几行」。
    let early: Vec<String> = {
        let Ok(mut lines) = LINES.lock() else { return };
        lines.drain(..).collect()
    };
    let old = fs::read_to_string(&path).unwrap_or_default();
    let merged = merge_tail(&old, &early, CAP, OLD_TAIL_LINES);
    if let Ok(mut lines) = LINES.lock() {
        lines.clear();
        for line in merged {
            if lines.len() == CAP {
                lines.pop_front();
            }
            lines.push_back(line);
        }
    }
    // 早期那些行补进文件，下次冷启动还能看到它们。
    for line in &early {
        write_file(line);
    }
    log("日志已就绪");
}

/// 上一次运行留下的尾巴 + 本进程 attach 前的行，按时间顺序合并，最多留 `cap` 行。
fn merge_tail(file_text: &str, early: &[String], cap: usize, old_max: usize) -> Vec<String> {
    let tail: Vec<&str> = file_text.lines().rev().take(old_max).collect();
    let mut merged: Vec<String> = tail.into_iter().rev().map(str::to_string).collect();
    merged.extend(early.iter().cloned());
    if merged.len() > cap {
        merged.drain(..merged.len() - cap);
    }
    merged
}

/// 记一行 INFO。保留这个无等级签名，兼容全部既有调用点。
pub fn log(msg: impl AsRef<str>) {
    log_at(Level::Info, msg);
}

/// 记一行带等级。时间戳用本机秒数，排障够用，也不引入依赖。
/// 格式为 `HH:MM:SS [LEVEL] 正文`，日志页按 `[LEVEL]` 分色与筛选。
pub fn log_at(level: Level, msg: impl AsRef<str>) {
    let line = format!("{} [{}] {}", stamp(), level.tag(), msg.as_ref());
    {
        let Ok(mut lines) = LINES.lock() else { return };
        if lines.len() == CAP {
            lines.pop_front();
        }
        lines.push_back(line.clone());
    }
    write_file(&line);
}

/// 最近 `limit` 行，旧的在前。
pub fn snapshot(limit: usize) -> Vec<String> {
    let Ok(lines) = LINES.lock() else { return Vec::new() };
    let skip = lines.len().saturating_sub(limit);
    lines.iter().skip(skip).cloned().collect()
}

/// 整份日志（日志页点「复制」时用）。
pub fn dump() -> String {
    snapshot(CAP).join("\n")
}

fn write_file(line: &str) {
    let Some(path) = FILE.get() else { return };
    if let Ok(meta) = fs::metadata(path) {
        if meta.len() > FILE_CAP {
            let _ = fs::write(path, "");
        }
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{line}");
    }
}

/// 本机时区偏移（分钟）。由手机侧启动时用 `shell.logTz` 报上来。
/// 没报过时按 UTC 记，并在日志里不额外标注——排障的人先看时间对不对齐。
static TZ_OFFSET_MINUTES: AtomicI32 = AtomicI32::new(i32::MIN);

/// 记下本机时区偏移。手机与电脑都在进程里调一次即可。
pub fn set_tz_offset_minutes(minutes: i32) {
    TZ_OFFSET_MINUTES.store(minutes, Ordering::Relaxed);
}

fn stamp() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    // 用户看到的时间必须和手机系统时间一致：日志是给人排障用的，
    // 差 8 小时会把「几点出的问题」对错。偏移由手机侧报上来，
    // 没报过就退回 UTC（不猜时区，猜错更糟）。
    let offset = TZ_OFFSET_MINUTES.load(Ordering::Relaxed);
    let local = if offset == i32::MIN {
        secs
    } else {
        secs + offset as i64 * 60
    };
    // 只取时分秒，手机屏幕上够看；日期对排障没帮助。
    let s = local.rem_euclid(86_400);
    format!("{:02}:{:02}:{:02}", s / 3600, (s % 3600) / 60, s % 60)
}

/// 安装 panic 钩子：发布档 abort 之前钩子仍会跑一次，把原因留在盘上。
///
/// 闪退时这是唯一能拿到线索的地方——Kotlin 侧崩溃同理（见 `MainActivity` 的兜底）。
pub fn install_panic_hook() {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let text = format!("PANIC {info}");
        // 先落崩溃文件：abort 之后就没有下一次机会了。
        if let Some(path) = CRASH_FILE.get() {
            if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
                let _ = writeln!(f, "{text}\n");
            }
        }
        log_at(Level::Error, &text);
        prev(info);
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_buffer_keeps_newest_lines() {
        log("第一条");
        log("第二条");
        let all = snapshot(2);
        assert_eq!(all.len(), 2, "最近两行应该都在");
        assert!(all[1].contains("第二条"), "最后一行是最新的");
    }

    #[test]
    fn dump_is_newline_joined() {
        log("甲");
        let text = dump();
        assert!(text.contains('甲'), "导出里应该带上刚写的行");
    }

    #[test]
    fn level_tag_is_in_log_line_and_parse_is_case_insensitive() {
        log_at(Level::Warn, "这是警告");
        log_at(Level::Error, "这是错误");
        let text = dump();
        assert!(text.contains("[WARN] 这是警告"), "warn 行要带 [WARN] 标签");
        assert!(text.contains("[ERROR] 这是错误"), "error 行要带 [ERROR] 标签");
        assert_eq!(Level::parse("warn"), Level::Warn, "等级解析不分大小写");
        assert_eq!(Level::parse("ERROR"), Level::Error);
        assert_eq!(Level::parse("随便"), Level::Info, "非法等级回落 info，不丢日志");
    }

    #[test]
    fn merge_tail_puts_old_file_tail_before_this_run_lines() {
        let merged = merge_tail(
            "旧一\n旧二\n",
            &["早期一".to_string(), "早期二".to_string()],
            600,
            120,
        );
        assert_eq!(
            merged,
            vec!["旧一", "旧二", "早期一", "早期二"],
            "文件里的旧尾巴在前、本进程 attach 前的行在后，才是时间顺序"
        );
    }

    #[test]
    fn merge_tail_keeps_only_old_tail_window_and_cap() {
        let old = (0..200).map(|i| format!("行{i}")).collect::<Vec<_>>().join("\n");
        let merged = merge_tail(&old, &["新".to_string()], 10, 120);
        assert_eq!(merged.len(), 10, "总长不超过 cap");
        assert_eq!(merged.last().map(String::as_str), Some("新"), "最新的行留在末尾");
        assert_eq!(merged.first().map(String::as_str), Some("行191"), "只取文件末尾 120 行，再按 cap 截头");
    }
}
