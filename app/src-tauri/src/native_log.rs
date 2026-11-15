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
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

/// 内存里留多少行。日志页只显示最近一批，早期内容落盘可查。
const CAP: usize = 600;

/// 落盘文件超过这个字节数就从头重写，避免无限长。
const FILE_CAP: u64 = 512 * 1024;

static LINES: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());
static FILE: OnceLock<PathBuf> = OnceLock::new();

/// 把日志文件放到固定的数据目录下。`install` 里调一次。
pub fn attach(app: &tauri::AppHandle) {
    use tauri::Manager;
    let Ok(dir) = app.path().app_data_dir() else { return };
    let _ = fs::create_dir_all(&dir);
    let path = dir.join("pocket-log.txt");
    let _ = FILE.set(path.clone());
    // 上一次运行留下的尾巴先装回内存：闪退之后重开，日志页里要能看到崩溃前那几行。
    if let Ok(raw) = fs::read_to_string(&path) {
        let tail: Vec<&str> = raw.lines().rev().take(120).collect();
        if let Ok(mut lines) = LINES.lock() {
            for line in tail.into_iter().rev() {
                if lines.len() == CAP {
                    lines.pop_front();
                }
                lines.push_back(line.to_string());
            }
        }
    }
    log("日志已就绪");
}

/// 记一行。时间戳用本机秒数，排障够用，也不引入依赖。
pub fn log(msg: impl AsRef<str>) {
    let line = format!("{} {}", stamp(), msg.as_ref());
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

fn stamp() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // 只取时分秒，手机屏幕上够看；日期对排障没帮助。
    let s = secs % 86_400;
    format!("{:02}:{:02}:{:02}", s / 3600, (s % 3600) / 60, s % 60)
}

/// 安装 panic 钩子：发布档 abort 之前钩子仍会跑一次，把原因留在盘上。
///
/// 闪退时这是唯一能拿到线索的地方——Kotlin 侧崩溃同理（见 `MainActivity` 的兜底）。
pub fn install_panic_hook() {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let text = format!("PANIC {info}");
        log(&text);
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
}
