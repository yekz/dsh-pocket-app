// 桌面端入口（Android/iOS 走 lib.rs 的 run()）
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    dsh_pocket_app_lib::run()
}
