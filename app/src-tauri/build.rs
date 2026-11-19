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

/// Windows 的 test harness 也要声明 v6 common-controls 依赖。
///
/// 为什么需要：tauri_build 把 v6 manifest（TaskDialogIndirect 等）通过
/// cargo:rustc-link-arg-bins 链到 bins。cargo test --lib 的 test harness 不是 bin，
/// 拿不到 manifest，加载器退回 comctl32 v5，加载期报 0xc0000139
/// （STATUS_ENTRYPOINT_NOT_FOUND）。这里用链接器的 /MANIFESTDEPENDENCY 给 target
/// 补一条 v6 依赖声明。它只写 manifest，不引入 resource.lib，所以不会和 bins
/// 已有的资源冲突（重复的 VERSION/RT_MANIFEST 会触发 CVT1100）。
fn link_test_manifest_on_windows() {
    // 用 CARGO_CFG_TARGET_OS 而非 cfg!(target_os)：后者是 build script 的编译主机，
    // 交叉编译 Android 时它也等于 windows，会把 Windows 链接参数误加进 Android 目标。
    let Ok(target_os) = std::env::var("CARGO_CFG_TARGET_OS") else {
        return;
    };
    if target_os != "windows" {
        return;
    }
    println!(
        "cargo:rustc-link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'"
    );
}

fn main() {
    bake_update_url();
    tauri_build::build();
    link_test_manifest_on_windows();
}
