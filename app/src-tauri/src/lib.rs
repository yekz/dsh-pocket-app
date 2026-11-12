// DSH Pocket App 的 Rust 侧：地址簿持久化、线路探测、连接与后台回切。
//
// 一条记录最多两套入口：
//   lan（http://192.168.x.x:3081 + 密码）——同一个 Wi-Fi 下最快；
//   wan（https://xxx.trycloudflare.com + 密码）——出门在外走这条。
// 连接策略：先探内网，通就用内网；不通退到公网；连着公网时每 10 秒回探内网，
// 一旦内网通了自动切回去（用户在外面回到家不用手动点）。

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, Url};

pub const POLL_SECS: u64 = 10;
pub const PROBE_TIMEOUT_MS: u64 = 3000;

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Server {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub lan_url: String,
    #[serde(default)]
    pub lan_pin: String,
    #[serde(default)]
    pub wan_url: String,
    #[serde(default)]
    pub wan_pin: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LineStatus {
    /// idle | lan | wan | offline
    pub channel: String,
    pub reachable: bool,
    pub ms: u64,
}

pub(crate) struct AppState {
    servers: Vec<Server>,
    /// 当前连的是哪台、走哪条线
    active: Option<(String, String)>, // (server id, channel)
    status: HashMap<String, LineStatus>,
}

impl Default for AppState {
    fn default() -> Self {
        Self { servers: Vec::new(), active: None, status: HashMap::new() }
    }
}

pub(crate) type Shared = Arc<Mutex<AppState>>;

fn store_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| format!("没有配置目录：{e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("建目录失败：{e}"))?;
    Ok(dir.join("servers.json"))
}

fn load_servers(app: &AppHandle) -> Vec<Server> {
    let Ok(p) = store_path(app) else { return Vec::new() };
    let Ok(raw) = std::fs::read_to_string(&p) else { return Vec::new() };
    serde_json::from_str::<Vec<Server>>(&raw).unwrap_or_default()
}

fn write_servers(app: &AppHandle, servers: &[Server]) -> Result<(), String> {
    let p = store_path(app)?;
    let body = serde_json::to_string_pretty(servers).map_err(|e| e.to_string())?;
    std::fs::write(&p, body).map_err(|e| format!("写地址簿失败：{e}"))?;
    // 里面是访问密码：仅本用户可读
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn new_id() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("s{nanos:x}")
}

/// 探一个入口是否活着。访问密码错了也算「线路通」——连通性与鉴权分开判断，
/// 密码错时应当让用户看到登录页并改密码，而不是被当成离线反复切换。
pub fn probe(base: &str) -> (bool, u64, u16) {
    let started = std::time::Instant::now();
    let url = format!("{}/", base.trim_end_matches('/'));
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_millis(PROBE_TIMEOUT_MS))
        .redirects(0)
        .build();
    let res = agent.get(&url).call();
    let ms = started.elapsed().as_millis() as u64;
    match res {
        Ok(r) => {
            let code = r.status();
            (code < 500, ms, code)
        }
        // 3xx/4xx 会被 ureq 当成 Err(Status)；能拿到状态码说明线路是通的
        Err(ureq::Error::Status(code, _)) => (code < 500, ms, code),
        Err(_) => (false, ms, 0),
    }
}

fn entry_url(server: &Server, channel: &str) -> Option<String> {
    let (base, pin) = match channel {
        "wan" => (&server.wan_url, &server.wan_pin),
        _ => (&server.lan_url, &server.lan_pin),
    };
    if base.trim().is_empty() {
        return None;
    }
    let base = base.trim().trim_end_matches('/');
    Some(if pin.trim().is_empty() {
        format!("{base}/")
    } else {
        // ?token= 在服务端会种 cookie，手机上就不用再输密码
        format!("{base}/?token={}", urlencode(pin.trim()))
    })
}

fn urlencode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn app_origin() -> &'static str {
    // 移动端与 Windows/Linux 用 https://tauri.localhost，macOS 用 tauri://localhost
    if cfg!(target_os = "macos") {
        "tauri://localhost/"
    } else {
        "https://tauri.localhost/"
    }
}

/// 连到某台电脑的某条线；channel 为 None 时自动「内网优先，不通退公网」。
pub(crate) fn connect_to(app: &AppHandle, shared: Shared, id: &str, channel: Option<String>) -> Result<String, String> {
    let server = {
        let st = shared.lock().unwrap();
        st.servers.iter().find(|s| s.id == id).cloned().ok_or_else(|| "电脑不存在".to_string())?
    };

    let (chosen, url) = match channel.as_deref() {
        Some(c) => (c.to_string(), entry_url(&server, c).ok_or_else(|| format!("没有配置{}{}", if c == "wan" { "公网" } else { "内网" }, "地址"))?),
        None => {
            let mut picked = None;
            if !server.lan_url.trim().is_empty() {
                let (ok, ms, _) = probe(&server.lan_url);
                if ok {
                    picked = Some(("lan".to_string(), ms));
                }
            }
            match picked {
                Some((c, ms)) => {
                    shared.lock().unwrap().status.insert(id.to_string(), LineStatus { channel: c.clone(), reachable: true, ms });
                    (c, entry_url(&server, "lan").unwrap())
                }
                None => ("wan".to_string(), entry_url(&server, "wan").ok_or_else(|| "内网不通，且没有配置公网地址".to_string())?),
            }
        }
    };

    let target = Url::parse(&url).map_err(|e| format!("地址不合法：{e}"))?;
    let webview = app.get_webview_window("main").ok_or_else(|| "找不到主窗口".to_string())?;
    webview.navigate(target).map_err(|e| format!("打开失败：{e}"))?;

    let mut st = shared.lock().unwrap();
    st.active = Some((id.to_string(), chosen.clone()));
    st.status.insert(id.to_string(), LineStatus { channel: chosen.clone(), reachable: true, ms: 0 });
    Ok(chosen)
}

/// 后台轮询：给所有电脑标线路状态；正在用公网时探测内网，通了自动切回。
fn spawn_watcher(app: AppHandle, shared: Shared) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(POLL_SECS));
        let (servers, active) = {
            let st = shared.lock().unwrap();
            (st.servers.clone(), st.active.clone())
        };

        let mut next_status: HashMap<String, LineStatus> = HashMap::new();
        for s in &servers {
            if s.lan_url.trim().is_empty() { continue; }
            let (ok, ms, _) = probe(&s.lan_url);
            next_status.insert(s.id.clone(), LineStatus { channel: if ok { "lan" } else { "idle" }.into(), reachable: ok, ms });
        }

        let mut switch_to: Option<String> = None;
        if let Some((id, channel)) = &active {
            let lan_ok = next_status.get(id).map(|s| s.reachable).unwrap_or(false);
            match channel.as_str() {
                // 用着公网、内网又通了 → 切回内网（回家自动直连）
                "wan" if lan_ok => switch_to = Some("lan".into()),
                // 用着内网、内网断了 → 退到公网
                "lan" if !lan_ok => {
                    if let Some(s) = servers.iter().find(|s| &s.id == id) {
                        if !s.wan_url.trim().is_empty() { switch_to = Some("wan".into()); }
                    }
                }
                _ => {}
            }
        }

        {
            let mut st = shared.lock().unwrap();
            for (id, st_item) in next_status.iter() {
                // 只更新「不是当前连接」的记录；当前连接的通道由 active 决定
                if let Some((aid, _)) = &st.active {
                    if aid == id { continue; }
                }
                st.status.insert(id.clone(), st_item.clone());
            }
        }

        if let Some(ch) = switch_to {
            if let Some((id, _)) = active.clone() {
                let _ = connect_to(&app, shared.clone(), &id, Some(ch));
            }
        }

        let payload = shared.lock().unwrap().status.clone();
        let _ = app.emit("pocket://status", payload);
    });
}

#[tauri::command]
fn list_servers(state: tauri::State<Shared>) -> Vec<Server> {
    state.lock().unwrap().servers.clone()
}

#[tauri::command]
fn save_server(app: AppHandle, state: tauri::State<Shared>, mut server: Server) -> Result<Vec<Server>, String> {
    if server.id.trim().is_empty() {
        server.id = new_id();
    }
    let mut st = state.lock().unwrap();
    match st.servers.iter_mut().find(|s| s.id == server.id) {
        Some(existing) => *existing = server.clone(),
        None => st.servers.push(server.clone()),
    }
    let servers = st.servers.clone();
    write_servers(&app, &servers)?;
    Ok(servers)
}

#[tauri::command]
fn delete_server(app: AppHandle, state: tauri::State<Shared>, id: String) -> Result<Vec<Server>, String> {
    let mut st = state.lock().unwrap();
    st.servers.retain(|s| s.id != id);
    st.status.remove(&id);
    if matches!(&st.active, Some((aid, _)) if aid == &id) {
        st.active = None;
    }
    let servers = st.servers.clone();
    write_servers(&app, &servers)?;
    Ok(servers)
}

#[tauri::command]
fn status_all(state: tauri::State<Shared>) -> HashMap<String, LineStatus> {
    state.lock().unwrap().status.clone()
}

#[tauri::command]
fn connect(app: AppHandle, state: tauri::State<Shared>, id: String, channel: Option<String>) -> Result<String, String> {
    connect_to(&app, state.inner().clone(), &id, channel)
}

/// 打开远程页面后注入一条最小控制条：当前线路 + 切内网/切公网 + 回列表。
/// 远程源拿不到 Tauri IPC，所以直接用 <a href> 导航，不走 invoke。
fn control_bar(server: &Server, channel: &str) -> String {
    let pill = "padding:8px 10px;border-radius:999px;background:rgba(17,20,27,.86);color:#e8ecf3;border:1px solid #333a48;text-decoration:none;backdrop-filter:blur(6px)";
    let line_label = if channel == "wan" { "公网" } else { "内网" };
    let other_url = if channel == "wan" {
        entry_url(server, "lan").unwrap_or_default()
    } else {
        entry_url(server, "wan").unwrap_or_default()
    };
    let other_label = if channel == "wan" { "切到内网" } else { "切到公网" };

    let mut html = format!("<span style=\"{pill}\">线路：{line_label}</span>");
    if !other_url.is_empty() {
        html.push_str(&format!("<a style=\"{pill}\" href=\"{other_url}\">{other_label}</a>"));
    }
    html.push_str(&format!("<a style=\"{pill}\" href=\"{}\">列表</a>", app_origin()));

    // 用 serde_json 转义 HTML 字符串，避免手写引号转义出错
    let html_lit = serde_json::to_string(&html).unwrap_or_else(|_| "''".into());
    format!(
        "(function(){{if(document.getElementById('__pocket_bar'))return;\
var host=document.createElement('div');host.id='__pocket_bar';\
host.style.cssText='position:fixed;z-index:2147483647;right:10px;bottom:calc(14px + env(safe-area-inset-bottom));display:flex;gap:6px;align-items:center;font:12px/1 -apple-system,system-ui,sans-serif';\
host.innerHTML={html_lit};document.documentElement.appendChild(host);}})();"
    )
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let shared: Shared = Arc::new(Mutex::new(AppState::default()));

    tauri::Builder::default()
        .manage(shared.clone())
        .invoke_handler(tauri::generate_handler![
            list_servers,
            save_server,
            delete_server,
            status_all,
            connect
        ])
        .setup({
            let shared = shared.clone();
            move |app| {
                let servers = load_servers(app.handle());
                {
                    let mut st = shared.lock().unwrap();
                    st.servers = servers;
                }
                spawn_watcher(app.handle().clone(), shared.clone());
                Ok(())
            }
        })
        .on_page_load(|webview, payload| {
            let url = payload.url().as_str().to_string();
            if !(url.starts_with("http://") || url.starts_with("https://")) || url.contains("tauri.localhost") {
                return; // 自己的页面不注入
            }
            let app = webview.app_handle().clone();
            let shared = app.state::<Shared>().inner().clone();
            let (server, channel) = {
                let st = shared.lock().unwrap();
                match &st.active {
                    Some((id, ch)) => match st.servers.iter().find(|s| &s.id == id) {
                        Some(s) => (s.clone(), ch.clone()),
                        None => return,
                    },
                    None => return,
                }
            };
            let script = control_bar(&server, &channel);
            let _ = webview.eval(&script);
        })
        .run(tauri::generate_context!())
        .expect("启动 DSH Pocket 失败");
}
