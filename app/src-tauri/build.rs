use std::fs;

/// 把 app/.env 里的 VITE_UPDATE_URL 烘进 Rust 常量。
///
/// 为什么要这么做：远程页（注入立面）没有 Tauri IPC，也不允许直接 fetch 更新清单
/// （清单服务器没有 CORS 头），所以「检查更新」只能由壳去取。壳需要知道清单地址，
/// 而地址的唯一来源是 app/.env（客户端构建时也读它）。在这里读一次、用 rustc-env
/// 传给代码，就不会出现第二份写死的 URL。
fn bake_update_url() {
    println!("cargo:rerun-if-changed=../.env");
    let raw = fs::read_to_string("../.env").unwrap_or_default();
    let mut url = String::new();
    for line in raw.lines() {
        let line = line.trim();
        if line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("VITE_UPDATE_URL=") {
            url = rest.trim().trim_matches('"').trim_matches('\'').to_string();
        }
    }
    println!("cargo:rustc-env=DSH_POCKET_UPDATE_URL={url}");
}

fn main() {
    bake_update_url();
    tauri_build::build()
}
