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

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LineStatus {
    /// 首选线路：lan | wan | offline（两条都不通）
    pub channel: String,
    pub reachable: bool,
    pub ms: u64,
    /// 内网单独的结果，列表里要分开显示各自延迟
    pub lan_ok: bool,
    pub lan_ms: u64,
    pub wan_ok: bool,
    pub wan_ms: u64,
}

impl LineStatus {
    /// 两条线都探一遍：内网优先，内网不通再看公网。
    fn probe_server(server: &Server) -> Self {
        let (lan_ok, lan_ms) = if server.lan_url.trim().is_empty() {
            (false, 0)
        } else {
            let (ok, ms, _) = probe(&server.lan_url);
            (ok, ms)
        };
        let (wan_ok, wan_ms) = if server.wan_url.trim().is_empty() {
            (false, 0)
        } else {
            let (ok, ms, _) = probe(&server.wan_url);
            (ok, ms)
        };
        let mut st = Self { lan_ok, lan_ms, wan_ok, wan_ms, ..Default::default() };
        if lan_ok {
            st.channel = "lan".into();
            st.reachable = true;
            st.ms = lan_ms;
        } else if wan_ok {
            st.channel = "wan".into();
            st.reachable = true;
            st.ms = wan_ms;
        } else {
            st.channel = "offline".into();
        }
        st
    }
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
                    let mut st = shared.lock().unwrap();
                    let mut ls = st.status.get(id).cloned().unwrap_or_default();
                    ls.channel = c.clone();
                    ls.reachable = true;
                    ls.ms = ms;
                    ls.lan_ok = true;
                    ls.lan_ms = ms;
                    st.status.insert(id.to_string(), ls);
                    (c, entry_url(&server, "lan").unwrap())
                }
                None => {
                    if let Some(url) = entry_url(&server, "wan") {
                        ("wan".to_string(), url)
                    } else if let Some(url) = entry_url(&server, "lan") {
                        // 探测失败不等于打不开（手机刚切网、宿主刚重启、探测偶发超时都可能）。
                        // 没有公网可退时仍按内网站点打开，让页面自己去报错，好过让按钮“没反应”。
                        ("lan".to_string(), url)
                    } else {
                        return Err("这台电脑没有可用的地址".to_string());
                    }
                }
            }
        }
    };

    let target = Url::parse(&url).map_err(|e| format!("地址不合法：{e}"))?;
    // 移动端只有一个 webview，标签不一定叫 main；取不到就退到第一个。
    let webview = app
        .get_webview_window("main")
        .or_else(|| app.webview_windows().values().next().cloned())
        .ok_or_else(|| "找不到主窗口".to_string())?;
    if let Err(e) = webview.navigate(target) {
        // 导航失败不致命：命令仍把 URL 交回前端，由页面自己跳。
        eprintln!("navigate failed: {e}");
    }

    let mut st = shared.lock().unwrap();
    st.active = Some((id.to_string(), chosen.clone()));
    let mut ls = st.status.get(id).cloned().unwrap_or_default();
    ls.channel = chosen.clone();
    ls.reachable = true;
    if chosen == "lan" {
        ls.lan_ok = true;
        ls.ms = ls.lan_ms;
    } else {
        ls.wan_ok = true;
        ls.ms = ls.wan_ms;
    }
    st.status.insert(id.to_string(), ls);
    // 把最终 URL 交回前端：Android 上 Rust 侧的 navigate 偶尔不生效，
    // 前端拿这个地址做一次兜底跳转。
    Ok(url)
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
            next_status.insert(s.id.clone(), LineStatus::probe_server(s));
        }

        let mut switch_to: Option<String> = None;
        if let Some((id, channel)) = &active {
            let lan_ok = next_status.get(id).map(|s| s.lan_ok).unwrap_or(false);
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
            st.status = next_status.clone();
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

/// 打开远程页面后注入顶部横条：机器名 + 当前线路延迟，点右侧「切换」下拉出所有电脑。
/// 远程源拿不到 Tauri IPC，所以只用 <a href> 导航，展开/收起用原生 <details>，不依赖脚本。
fn control_bar(
    servers: &[Server],
    active_id: &str,
    channel: &str,
    status: &HashMap<String, LineStatus>,
) -> String {
    // Claude 风格的暖灰底 + 陶土色强调，深色页面上也不刺眼
    const BG: &str = "rgba(38,38,36,.96)";
    const FG: &str = "#F5F4EF";
    const DIM: &str = "#A9A69B";
    const LINE: &str = "#3A3A36";
    const ACCENT: &str = "#D97757";
    const WARM: &str = "#C08B5C";

    let active_name = servers
        .iter()
        .find(|s| s.id == active_id)
        .map(|s| s.name.clone())
        .unwrap_or_else(|| "这台电脑".into());
    let active_status = status.get(active_id).cloned().unwrap_or_default();
    let (now_text, now_color) = if channel == "wan" {
        (format!("公网 {} ms", active_status.wan_ms), WARM)
    } else {
        (format!("内网 {} ms", active_status.lan_ms), ACCENT)
    };

    let chip = format!(
        "display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:999px;\
background:rgba(217,119,87,.14);color:{now_color};font-size:11px;line-height:1.4;letter-spacing:.01em"
    );

    // 顶上两条线都测出来就都亮出来：当前走的那条用强调色，另一条用暗色，一眼看出还有备线
    let mut chips_html = format!("<span style=\"{chip}\">{}</span>", esc_html(&now_text));
    if channel == "lan" && active_status.wan_ok {
        chips_html.push_str(&format!(
            "<span style=\"{chip};background:rgba(192,139,92,.12);color:{WARM}\">公网 {} ms</span>",
            active_status.wan_ms
        ));
    } else if channel == "wan" && active_status.lan_ok {
        chips_html.push_str(&format!(
            "<span style=\"{chip};background:rgba(217,119,87,.14);color:{ACCENT}\">内网 {} ms</span>",
            active_status.lan_ms
        ));
    }

    let mut rows = String::new();
    for s in servers {
        let st = status.get(&s.id).cloned().unwrap_or_else(|| LineStatus::probe_server(s));
        let best = if st.lan_ok { "lan" } else if st.wan_ok { "wan" } else { "" };
        let href = if best.is_empty() { String::new() } else { entry_url(s, best).unwrap_or_default() };
        let current = s.id == active_id;
        let bg = if current { "rgba(245,244,239,.07)" } else { "transparent" };

        let mut chips = String::new();
        if st.lan_ok {
            chips.push_str(&format!(
                "<span style=\"color:{ACCENT};font-size:11px;white-space:nowrap\">内网 {} ms</span>",
                st.lan_ms
            ));
        }
        if st.wan_ok {
            chips.push_str(&format!(
                "<span style=\"color:{WARM};font-size:11px;white-space:nowrap\">公网 {} ms</span>",
                st.wan_ms
            ));
        }
        if chips.is_empty() {
            chips.push_str(&format!("<span style=\"color:{DIM};font-size:11px\">离线</span>"));
        }

        rows.push_str(&format!(
            "<a href=\"{href}\" style=\"display:flex;align-items:center;justify-content:space-between;gap:14px;\
padding:9px 10px;border-radius:8px;color:{FG};text-decoration:none;background:{bg}\">\
<span style=\"overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px\">{name}{mark}</span>\
<span style=\"display:flex;gap:8px;flex-shrink:0\">{chips}</span></a>",
            href = esc_attr(&href),
            name = esc_html(&s.name),
            mark = if current { " · 当前" } else { "" },
            chips = chips,
            bg = bg,
            FG = FG,
        ));
    }

    let panel = format!(
        "position:absolute;right:0;top:calc(100% + 10px);min-width:290px;max-width:86vw;\
background:{BG};border:1px solid {LINE};border-radius:14px;padding:6px;display:flex;flex-direction:column;gap:2px;\
box-shadow:0 12px 32px rgba(0,0,0,.38)"
    );

    let html = format!(
        "<div style=\"display:flex;align-items:center;gap:8px;min-width:0;flex:1\">\
<span style=\"overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;font-size:13px;color:{FG}\">{name}</span>\
{chips}</div>\
<details style=\"position:relative\">\
<summary style=\"cursor:pointer;list-style:none;display:inline-flex;align-items:center;gap:5px;\
padding:6px 11px;border-radius:999px;border:1px solid {LINE};color:{FG};font-size:12px\">切换 ▾</summary>\
<div style=\"{panel}\">{rows}\
<a href=\"{origin}\" style=\"display:block;padding:9px 10px;margin-top:4px;border-top:1px solid {LINE};\
color:{DIM};text-decoration:none;font-size:12px\">电脑列表 / 添加</a></div></details>",
        FG = FG,
        name = esc_html(&active_name),
        chips = chips_html,
        panel = panel,
        rows = rows,
        origin = app_origin(),
        LINE = LINE,
        DIM = DIM,
    );

    let html_lit = serde_json::to_string(&html).unwrap_or_else(|_| "''".into());
    // 横条是 fixed 的，给页面顶部让出同样的高度，避免盖住 DSH 自己的顶栏
    format!(
        "(function(){{if(document.getElementById('__pocket_bar'))return;\
var bar='calc(44px + env(safe-area-inset-top,0px))';\
var style=document.createElement('style');style.id='__pocket_bar_style';\
style.textContent='html,body{{height:100% !important;overflow:hidden !important}}\
body{{padding-top:'+bar+' !important;box-sizing:border-box !important}}\
#root{{height:100% !important;max-height:100% !important;box-sizing:border-box !important}}\
#root>*{{height:100% !important;max-height:100% !important}}';\
document.head.appendChild(style);\
var host=document.createElement('div');host.id='__pocket_bar';\
host.style.cssText='position:fixed;z-index:2147483647;left:0;right:0;top:0;box-sizing:border-box;\
height:'+bar+';padding:env(safe-area-inset-top,0px) 12px 0;display:flex;align-items:center;gap:10px;\
background:{BG};color:{FG};border-bottom:1px solid {LINE};backdrop-filter:blur(10px);\
font:13px/1.35 -apple-system,BlinkMacSystemFont,\"Segoe UI\",system-ui,sans-serif';\
host.innerHTML={html_lit};document.documentElement.appendChild(host);}})();",
        BG = BG,
        FG = FG,
        LINE = LINE,
    )
}

fn esc_html(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn esc_attr(s: &str) -> String {
    esc_html(s).replace('"', "&quot;").replace('\'', "&#39;")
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
            let (servers, active_id, channel, status) = {
                let st = shared.lock().unwrap();
                match &st.active {
                    Some((id, ch)) => {
                        (st.servers.clone(), id.clone(), ch.clone(), st.status.clone())
                    }
                    None => return,
                }
            };
            let script = control_bar(&servers, &active_id, &channel, &status);
            let _ = webview.eval(&script);
        })
        .run(tauri::generate_context!())
        .expect("启动 DSH Pocket 失败");
}
