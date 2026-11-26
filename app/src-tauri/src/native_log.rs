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

    /// 等级文件在 [`LEVEL_FILES`] 里的下标，必须与 attach 里的文件名顺序一致。
    fn index(self) -> usize {
        match self {
            Level::Info => 0,
            Level::Warn => 1,
            Level::Error => 2,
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
/// 每个等级一份独立文件，日志页点哪个等级就只读那一份。
/// 主文件 pocket-log.txt 仍保留全量时间线，诊断包 / plog 导出照旧用它。
static LEVEL_FILES: OnceLock<[PathBuf; 3]> = OnceLock::new();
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
    // 等级文件与主文件同目录，文件名固定；数组下标对应 Level 的三档。
    let level_files = [
        dir.join("pocket-log-info.txt"),
        dir.join("pocket-log-warn.txt"),
        dir.join("pocket-log-error.txt"),
    ];
    let _ = LEVEL_FILES.set(level_files);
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
    // 等级文件也补：否则按级查看时，冷启动那几条只在主文件里，等级页看不到。
    for line in &early {
        write_file(line);
        if let Some(level) = level_from_line(line) {
            write_level_file(level, line);
        }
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

/// 日志落盘前的凭据脱敏。日志页支持整份复制外发（见 `dump`），所以这里是最后一道闸：
/// 不管调用点在 dispatch、lib.rs 还是 tailcat，凡写进日志的文本都先抹掉凭据。
///
/// 覆盖四类形态：
/// 1. JSON 字段值：`"lanPin":"密文"`、`"wanPin": "密文"`、`"token":"密文"` 等；
/// 2. 字面 token：`nodekey:<64hex>`、`privkey:<64hex>`；
/// 3. URL query：`?token=密文` / `&token=密文`；
/// 4. tailcat 隧道地址：`tc:密文`（拿到就能拨进隧道，等同凭据）。
///
/// 保留字段名与 `***` 标记，排障时还能看出「哪个字段被换了」，不至于丢失诊断线索。
/// tc 地址额外留长度：enroll 注记要能看出写回成功、地址多长，而不是只剩一句「成功」。
/// 不引入 regex crate：逐字符扫描，零分配（除结果串），发布档 abort 也不怕。
fn redact(input: &str) -> String {
    const MASK: &str = "***";
    /// JSON 里值需要脱敏的键（小写比较）。PIN 与各类密钥都在此列。
    const SECRET_KEYS: &[&str] = &[
        "lanpin", "wanpin", "pin", "token", "secret", "nodekey", "privatekey",
        "enrollmenttoken", "accesstoken", "refreshtoken",
    ];
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < bytes.len() {
        // 1. JSON 字段：`"key"<空白>:<空白>"value"`。键必须带引号，避免误伤普通文本。
        if bytes[i] == b'"' {
            if let Some((key_end, key)) = quoted(bytes, i) {
                let mut p = key_end;
                while p < bytes.len() && bytes[p].is_ascii_whitespace() { p += 1; }
                if p < bytes.len() && bytes[p] == b':' {
                    p += 1;
                    while p < bytes.len() && bytes[p].is_ascii_whitespace() { p += 1; }
                    if p < bytes.len() && bytes[p] == b'"' {
                        if let Some((val_end, _)) = quoted(bytes, p) {
                            if SECRET_KEYS.contains(&key.to_ascii_lowercase().as_str()) {
                                out.push('"');
                                out.push_str(&key);
                                out.push_str("\":\"");
                                out.push_str(MASK);
                                out.push('"');
                                i = val_end;
                                continue;
                            }
                        }
                    }
                }
            }
        }
        // 2. 字面 token：`nodekey:` / `privkey:` 后跟至少 8 位十六进制。
        if let Some(prefix) = ["nodekey:", "privkey:"].iter().find(|p| {
            bytes[i..].len() >= p.len() && bytes[i..i + p.len()].eq_ignore_ascii_case(p.as_bytes())
        }) {
            let hex_start = i + prefix.len();
            let mut hex_end = hex_start;
            while hex_end < bytes.len() && bytes[hex_end].is_ascii_hexdigit() { hex_end += 1; }
            if hex_end - hex_start >= 8 {
                out.push_str(prefix);
                out.push_str(MASK);
                i = hex_end;
                continue;
            }
        }
        // 3. URL query：`?token=` / `&token=<值>`，值截到 & 或引号或空白。
        if bytes[i] == b'?' || bytes[i] == b'&' {
            if let Some(rest) = input[i + 1..].strip_prefix("token=") {
                let consumed = i + 1 + "token=".len();
                let mut end = consumed;
                while end < bytes.len()
                    && bytes[end] != b'&'
                    && bytes[end] != b'"'
                    && !bytes[end].is_ascii_whitespace()
                { end += 1; }
                out.push(bytes[i] as char);
                out.push_str("token=");
                out.push_str(MASK);
                i = end;
                let _ = rest;
                continue;
            }
        }
        // 4. tailcat 地址：`tc:` 后至少 3 个非空白字符才算地址，截到空白或常见分隔符。
        //    enroll 注记用 ` | ` 连接，JSON 值以引号收尾，两端都要正确断开。
        if bytes[i..].len() >= 3 && bytes[i..i + 3].eq_ignore_ascii_case(b"tc:") {
            let mut end = i + 3;
            while end < bytes.len() {
                let b = bytes[end];
                if b.is_ascii_whitespace()
                    || matches!(b, b'"' | b'\'' | b'|' | b',' | b';' | b')' | b']' | b'}' | b'<')
                {
                    break;
                }
                end += 1;
            }
            if end - (i + 3) >= 3 {
                out.push_str("tc:***(len=");
                out.push_str(&(end - i - 3).to_string());
                out.push(')');
                i = end;
                continue;
            }
        }
        // 普通字符：按 UTF-8 边界推进，别在中文中间切开。
        let ch = input[i..].chars().next().expect("i 在字节边界内");
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// 从 `start` 处的双引号读出一段字符串，返回（结束位置, 内容）。无闭合引号返回 None。
fn quoted(bytes: &[u8], start: usize) -> Option<(usize, &str)> {
    let mut j = start + 1;
    while j < bytes.len() {
        if bytes[j] == b'\\' { j += 2; continue; }
        if bytes[j] == b'"' {
            return Some((j + 1, std::str::from_utf8(&bytes[start + 1..j]).ok()?));
        }
        j += 1;
    }
    None
}

/// 记一行带等级。时间戳用本机秒数，排障够用，也不引入依赖。
/// 格式为 `YYYY-MM-DD HH:MM:SS [LEVEL] 正文`，日志页按 `[LEVEL]` 分色与筛选。
/// 带日期才能把跨天的旧尾巴和新一行分开；只记时分秒会把昨天的崩溃看成今天。
/// 落盘前统一过一遍 [`redact`]：日志会被用户整份复制外发，凭据绝不能出现在里面。
pub fn log_at(level: Level, msg: impl AsRef<str>) {
    let line = format!("{} [{}] {}", stamp(), level.tag(), redact(msg.as_ref()));
    {
        let Ok(mut lines) = LINES.lock() else { return };
        if lines.len() == CAP {
            lines.pop_front();
        }
        lines.push_back(line.clone());
    }
    write_file(&line);
    write_level_file(level, &line);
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
    write_to_path(path, line);
}

/// 把一行追加到对应等级的文件。与主文件共用封顶策略，单档写爆也不会无限长。
fn write_level_file(level: Level, line: &str) {
    let Some(files) = LEVEL_FILES.get() else { return };
    write_to_path(&files[level.index()], line);
}

/// 落盘一处：超过 FILE_CAP 就清空重写，再 append 一行。失败一律忽略——日志不能带走 App。
fn write_to_path(path: &PathBuf, line: &str) {
    if let Ok(meta) = fs::metadata(path) {
        if meta.len() > FILE_CAP {
            let _ = fs::write(path, "");
        }
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{line}");
    }
}

/// 从一行已格式化的日志里取出等级，找不到标签返回 None。
/// 只用于给 attach 前的早期行补写等级文件，格式与 [`log_at`] 一致。
pub(crate) fn level_from_line(line: &str) -> Option<Level> {
    // log_at 的格式固定为 `YYYY-MM-DD HH:MM:SS [LEVEL] 正文`：时间戳 19 字节 + 1 空格，
    // 标签从第 20 字节起。只认这个位置，正文里出现 `[INFO]` 不能改变等级归属。
    let tag = line.get(20..)?.strip_prefix('[')?;
    let end = tag.find(']')?;
    match &tag[..end] {
        "INFO" => Some(Level::Info),
        "WARN" => Some(Level::Warn),
        "ERROR" => Some(Level::Error),
        _ => None,
    }
}

/// 读某个等级文件的全部内容，供日志页按级显示。等级由字符串解析，非法值回落 Info。
pub fn dump_level(level_str: &str) -> String {
    let level = Level::parse(level_str);
    let Some(files) = LEVEL_FILES.get() else { return String::new() };
    fs::read_to_string(&files[level.index()]).unwrap_or_default()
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
    let offset = if offset == i32::MIN { 0 } else { offset };
    stamp_at(secs, Some(offset))
}

/// 把 Unix 秒按给定时区偏移格式化成 `YYYY-MM-DD HH:MM:SS`。
/// 拆成独立函数：测试用固定秒数钉住跨天与负偏移，不受运行时刻影响。
/// 日期用 civil-from-days 算法手算，避免引入 chrono（发布档不许新增依赖）。
fn stamp_at(secs: i64, offset_minutes: Option<i32>) -> String {
    let local = secs + offset_minutes.unwrap_or(0) as i64 * 60;
    let days = local.div_euclid(86_400);
    let s = local.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02}",
        s / 3600,
        (s % 3600) / 60,
        s % 60
    )
}

/// Howard Hinnant 的 civil_from_days：把「1970-01-01 起的天数」换算成年月日。
/// 不引入 chrono，纯整数运算，负天数（1970 前）也正确。
fn civil_from_days(days_since_epoch: i64) -> (i64, i64, i64) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097; // [0, 146096]
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = mp + if mp < 10 { 3 } else { -9 }; // [1, 12]
    (y + if m <= 2 { 1 } else { 0 }, m, d)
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

    #[test]
    fn stamp_has_full_date_and_honors_tz_offset() {
        // 2026-01-01 00:00:00 UTC，用固定秒数钉住，不受测试运行时刻影响。
        const EPOCH: i64 = 1_767_225_600;
        assert_eq!(stamp_at(EPOCH, None), "2026-01-01 00:00:00", "没报时区时按 UTC 记完整日期");
        assert_eq!(stamp_at(EPOCH, Some(480)), "2026-01-01 08:00:00", "东八区加 8 小时");
        assert_eq!(stamp_at(EPOCH - 1, Some(480)), "2026-01-01 07:59:59", "东八区不跨天");
        assert_eq!(stamp_at(EPOCH, Some(-60)), "2025-12-31 23:00:00", "负偏移跨年前要借位");
        assert_eq!(stamp_at(EPOCH, Some(0)), "2026-01-01 00:00:00", "零偏移等同 UTC");
    }

    #[test]
    fn level_index_matches_level_file_order() {
        assert_eq!(Level::Info.index(), 0, "info 对应第一个等级文件");
        assert_eq!(Level::Warn.index(), 1, "warn 对应第二个等级文件");
        assert_eq!(Level::Error.index(), 2, "error 对应第三个等级文件");
    }

    #[test]
    fn level_from_line_parses_each_tag() {
        assert_eq!(level_from_line("2026-01-01 00:00:00 [INFO] 甲"), Some(Level::Info));
        assert_eq!(level_from_line("2026-01-01 00:00:00 [WARN] 乙"), Some(Level::Warn));
        assert_eq!(level_from_line("2026-01-01 00:00:00 [ERROR] 丙"), Some(Level::Error));
        assert_eq!(level_from_line("没有等级标签的旧行"), None, "老日志没有标签就跳过");
    }

    #[test]
    fn dump_level_without_attach_is_empty_not_panic() {
        // 单测环境没有 attach，等级文件未设；读不到就返回空，绝不能 panic（发布档 abort）。
        let _ = dump_level("warn");
        let _ = dump_level("随便");
    }

    #[test]
    fn log_line_starts_with_full_date() {
        log("date-check-unique-marker");
        let text = dump();
        let line = text
            .lines()
            .find(|l| l.contains("date-check-unique-marker"))
            .expect("刚写的行要在导出里");
        assert!(line.starts_with("20"), "日志行要以完整日期（20xx-）开头，实测: {line}");
        assert!(line.contains(" [INFO] "), "日期后面仍是 [LEVEL] 标签，实测: {line}");
    }

    #[test]
    fn log_redacts_credentials_from_any_entry_point() {
        // saveServer 的入参里 PIN 在第 86 字符，clip(120) 挡不住。
        // 脱敏必须在日志统一入口做，不能靠各调用点自觉。
        log(format!(
            "→ shell.saveServer {{\"name\":\"PC\",\"lanUrl\":\"http://10.0.0.2:3081\",\"lanPin\":\"{}\",\"wanPin\":\"{}\"}}",
            "SECRET_LAN_PIN", "SECRET_WAN_PIN"
        ));
        log("← shell.tailcatIdentity {\"nodekey\":\"nodekey:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789\"}");
        let text = dump();
        assert!(!text.contains("SECRET_LAN_PIN"), "lanPin 不得落进日志，实测: {text}");
        assert!(!text.contains("SECRET_WAN_PIN"), "wanPin 不得落进日志，实测: {text}");
        assert!(!text.contains("abcdef0123456789"), "nodekey 正文不得落进日志，实测: {text}");
        assert!(text.contains("lanPin"), "字段名要保留，排障需要知道是哪个字段被脱敏");
        assert!(text.contains("***"), "脱敏处要有可见标记");
    }

    /// H-17：tailcat 的 `tc:` 地址也是凭据（拿到就能拨进隧道），
    /// enroll 注记里整串写进日志会让复制出去的诊断包泄露它。
    /// 脱敏后仍要留下「哪一步、多长的地址」，否则排障分不清成功与半截回包。
    #[test]
    fn audit_h17_redacts_raw_tailcat_address_but_keeps_length() {
        let redacted = redact("s1[lan]: 成功写入 tc:SECRET123456 | 下一台");
        assert!(!redacted.contains("SECRET123456"), "tc 地址正文不得落进日志，实测: {redacted}");
        assert!(redacted.contains("tc:"), "要保留是哪类地址，实测: {redacted}");
        assert!(redacted.contains("len=12"), "要保留地址长度供排障，实测: {redacted}");
        assert!(redacted.contains("成功写入"), "同一行其它诊断文字不能丢，实测: {redacted}");
        assert!(redacted.contains("下一台"), "分隔符后的内容不能一起吃掉，实测: {redacted}");
    }

    #[test]
    fn audit_h17_redacts_tailcat_address_in_json_field() {
        let redacted = redact("{\"address\":\"tc://abcdefXYZ98765\"}");
        assert!(!redacted.contains("abcdefXYZ98765"), "JSON 里的 tc 地址也要脱敏，实测: {redacted}");
        assert!(redacted.contains("address"), "字段名保留");
    }
}
