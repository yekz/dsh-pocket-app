/// 更新清单地址的来源优先级：进程环境变量 > app/.env 文件。
///
/// CI checkout 里没有 app/.env（被 gitignore），release.yml 只提供进程环境变量。
/// 旧版 build.rs 只读文件，于是把空串烘进包，点检查更新就报「没配更新服务器」。
/// build.rs 与 cargo test --lib 共用这一份解析，避免两边口径分叉。
pub fn resolve_update_url(env_value: Option<&str>, dotenv: Option<&str>) -> String {
    let from_env = env_value
        .unwrap_or("")
        .trim()
        .trim_matches('"')
        .trim_matches('\'');
    if !from_env.is_empty() {
        return from_env.to_string();
    }

    for line in dotenv.unwrap_or("").lines() {
        let line = line.trim();
        if line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("VITE_UPDATE_URL=") {
            return rest.trim().trim_matches('"').trim_matches('\'').to_string();
        }
    }

    String::new()
}
