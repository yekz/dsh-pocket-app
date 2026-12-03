use std::fs;

#[path = "build_env.rs"]
mod build_env;

/// 把 VITE_UPDATE_URL 烘进 Rust 常量。
///
/// 为什么要这么做：远程页（注入立面）没有 Tauri IPC，也不允许直接 fetch 更新清单
/// （清单服务器没有 CORS 头），所以「检查更新」只能由壳去取。壳需要知道清单地址，
/// 来源按优先级取进程环境变量、再回退 app/.env（客户端构建也读同一份）。
/// CI checkout 没有 app/.env，只给进程环境变量；只读文件会把空串烘进包。
fn bake_update_url() {
    println!("cargo:rerun-if-changed=../.env");
    println!("cargo:rerun-if-env-changed=VITE_UPDATE_URL");
    let url = build_env::resolve_update_url(
        std::env::var("VITE_UPDATE_URL").ok().as_deref(),
        fs::read_to_string("../.env").ok().as_deref(),
    );
    if url.is_empty() {
        panic!(
            "构建缺少 VITE_UPDATE_URL：CI 在 workflow env 里给；本机把 app/.env.example 复制成 app/.env，\
             或临时 VITE_UPDATE_URL=… npm --prefix app run build。空串烘进包后点检查更新只会说「没配更新服务器」。"
        );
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
