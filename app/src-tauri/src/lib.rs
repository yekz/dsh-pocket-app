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
use std::time::{Duration, Instant};

use tauri::webview::WebviewBuilder;
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl};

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
    /// 不通的具体原因（超时 / 拒绝连接 / 域名解析失败…）。通的线路留空。
    /// 有这句提示，用户才知道是「没连同一个 Wi-Fi」还是「服务没开」。
    pub lan_note: String,
    pub wan_note: String,
}

impl LineStatus {
    /// 两条线都探一遍：内网优先，内网不通再看公网。两条都记下各自结果与失败原因。
    ///
    /// `lan_capable` 来自界面（手机没连 Wi-Fi 时是 false）：这种情况下内网绝对不可达，
    /// 直接判定失败并写清原因，省掉 3 秒超时——否则用户看到的是转很久圈然后「超时」。
    fn probe_server(server: &Server, lan_capable: bool) -> Self {
        let (lan_ok, lan_ms, lan_note) = if server.lan_url.trim().is_empty() {
            (false, 0, String::new())
        } else if !lan_capable {
            (false, 0, LAN_NO_WIFI_NOTE.to_string())
        } else {
            let (ok, ms, _, note) = probe_detail(&server.lan_url);
            (ok, ms, note)
        };
        let (wan_ok, wan_ms, wan_note) = if server.wan_url.trim().is_empty() {
            (false, 0, String::new())
        } else {
            let (ok, ms, _, note) = probe_detail(&server.wan_url);
            (ok, ms, note)
        };
        let mut st = Self {
            lan_ok,
            lan_ms,
            wan_ok,
            wan_ms,
            lan_note,
            wan_note,
            ..Default::default()
        };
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

/// 手机没连 Wi-Fi（或没联网）时给内网写的失败原因。
pub const LAN_NO_WIFI_NOTE: &str = "手机没连 Wi-Fi，内网连不上";

/// 「没 Wi-Fi」这个判断的有效期。过期后照常探一次内网：
/// 手机重新连上 Wi-Fi 时界面可能不在我们手里，只有真实探测能把线路切回来。
pub const CAPABILITY_TTL: Duration = Duration::from_secs(25);

/// 当前是否「可能连得通内网」：界面说没 Wi-Fi 也只信 CAPABILITY_TTL 这么久。
fn lan_capable_now(st: &AppState) -> bool {
    if st.lan_capable {
        return true;
    }
    match st.lan_capable_at {
        Some(at) => at.elapsed() >= CAPABILITY_TTL,
        None => true,
    }
}

pub(crate) struct AppState {
    servers: Vec<Server>,
    /// 当前连的是哪台、走哪条线
    active: Option<(String, String)>, // (server id, channel)
    status: HashMap<String, LineStatus>,
    /// 界面报告的「当前网络能不能到局域网」：手机连蜂窝时 false，探测前直接判内网不通。
    lan_capable: bool,
    /// 上一次收到界面「有没有 Wi-Fi」的时刻。这只是一次**快照**：
    /// 手机切回 Wi-Fi 时界面可能已经换成远程页面（我们的 JS 不在跑），
    /// 没人来更新它，所以用过一阵子就得让真实探测重新说话。
    lan_capable_at: Option<Instant>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            servers: Vec::new(),
            active: None,
            status: HashMap::new(),
            lan_capable: true,
            lan_capable_at: None,
        }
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
/// 探测失败时给出人话原因：用户看到的「不通」必须能指导下一步动作。
fn why_failed(err: &ureq::Error) -> String {
    match err {
        ureq::Error::Status(code, _) => format!("HTTP {code}"),
        ureq::Error::Transport(t) => {
            let raw = t.to_string();
            let low = raw.to_ascii_lowercase();
            if low.contains("timed out") || low.contains("timeout") {
                format!("超时（{}s 没响应）", PROBE_TIMEOUT_MS / 1000)
            } else if low.contains("refused") {
                "拒绝连接（服务没在这台机器上跑）".to_string()
            } else if low.contains("dns") || low.contains("resolve") || low.contains("name or service") {
                "域名解析失败".to_string()
            } else if low.contains("unreachable") || low.contains("no route") {
                "网络不可达（多半不在同一个 Wi-Fi）".to_string()
            } else if low.contains("certificate") || low.contains("tls") || low.contains("ssl") {
                "证书错误".to_string()
            } else if low.contains("connection reset") || low.contains("closed") {
                "连接被中断".to_string()
            } else {
                raw.chars().take(80).collect()
            }
        }
    }
}

/// 5xx 的正文里带一句人话时就用它当提示。
/// 自建中转在、但电脑端还没连上来时，中转回的是 503 + 「dsh-pocket 未连接…」，
/// 比「HTTP 503」更能让用户知道该去电脑上点「开启公网访问」。
fn bad_status_note(code: u16, resp: ureq::Response) -> String {
    let body = resp.into_string().unwrap_or_default();
    let text = body.trim();
    let lower = text.to_ascii_lowercase();
    if text.contains("dsh-pocket") && (text.contains("未连接") || lower.contains("no device is connected"))
    {
        return "中转通了，但电脑端「公网访问」没开".to_string();
    }
    format!("HTTP {code}")
}

/// 探一个入口：返回 (是否通, 耗时 ms, HTTP 状态码, 不通的原因)。
pub fn probe_detail(base: &str) -> (bool, u64, u16, String) {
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
            let ok = code < 500;
            let note = if ok { String::new() } else { bad_status_note(code, r) };
            (ok, ms, code, note)
        }
        // 3xx/4xx 会被 ureq 当成 Err(Status)；能拿到状态码说明线路是通的
        Err(ureq::Error::Status(code, resp)) => {
            let ok = code < 500;
            let note = if ok { String::new() } else { bad_status_note(code, resp) };
            (ok, ms, code, note)
        }
        Err(e) => (false, ms, 0, why_failed(&e)),
    }
}

/// 问一句「这台电脑还认这个密码吗」：代理对 `?pocket-check=1` 直接回 204/401。
///
/// 有它，App 就不会把用户丢到密码页——那看起来像「明明配置过了还要登录」。
/// 返回 Some(true)=认、Some(false)=不认、None=问不出来（离线/超时/老版本插件）。
fn pin_valid(base: &str, pin: &str) -> Option<bool> {
    let base = base.trim().trim_end_matches('/');
    if base.is_empty() || pin.trim().is_empty() {
        return None;
    }
    let url = format!("{base}/?token={}&pocket-check=1", urlencode(pin.trim()));
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_millis(PROBE_TIMEOUT_MS))
        .redirects(0)
        .build();
    match agent.get(&url).call() {
        Ok(r) => Some(r.status() == 204 || r.status() < 400),
        // 4xx/3xx 被 ureq 当成 Err(Status)：401 就是不认，其它（3xx/404）当「说不准」
        Err(ureq::Error::Status(code, _)) => match code {
            401 | 403 => Some(false),
            300..=399 => Some(true),
            _ => None,
        },
        Err(_) => None,
    }
}

pub fn probe(base: &str) -> (bool, u64, u16) {
    let (ok, ms, code, _) = probe_detail(base);
    (ok, ms, code)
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

/// 某条线上存的密码还认不认：拿它去问代理（见 [`pin_valid`]）。
fn pin_line_valid(server: &Server, channel: &str) -> Option<bool> {
    let (base, pin) = match channel {
        "wan" => (&server.wan_url, &server.wan_pin),
        _ => (&server.lan_url, &server.lan_pin),
    };
    pin_valid(base, pin)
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

/// 应用自己页面的 origin —— 必须和运行时实际用的那一套完全一致，否则「电脑列表」链接
/// 会被 WebView 当成真主机去连（Android 上表现为 net::ERR_CONNECTION_REFUSED）。
///
/// 规则来自 tauri 的窗口配置 `useHttpsScheme`（默认 false）：
///   macOS          → `tauri://localhost/`
///   Windows/Android → `http(s)://tauri.localhost/`（http 时才是默认值）
/// 读配置而不是写死，将来改了 useHttpsScheme 也不会又错一遍。
fn app_origin(app: &AppHandle) -> String {
    if cfg!(target_os = "macos") {
        return "tauri://localhost/".to_string();
    }
    let https = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .map(|w| w.use_https_scheme)
        .unwrap_or(false);
    format!(
        "{}://tauri.localhost/",
        if https { "https" } else { "http" }
    )
}

/// 连到某台电脑的某条线；channel 为 None 时自动「内网优先，不通退公网」。
/// 每台电脑 × 每条线一个独立 webview：切机器只是显隐，页面停在原地、不重新加载。
/// 移动端只有一个 webview，那里仍走导航（见 [`open_view`] 的 `cfg(mobile)` 分支）。
fn view_label(id: &str, channel: &str) -> String {
    format!("pocket-{id}-{channel}")
}

/// 藏起所有「电脑页面」，露出 App 自己的列表页（仅桌面端存在多个 webview）。
#[cfg(desktop)]
fn hide_views(app: &AppHandle) {
    for (label, view) in app.webviews() {
        if label.starts_with("pocket-") {
            let _ = view.hide();
        }
    }
}

/// 往某个页面上重画胶囊条（切过去之后「当前」高亮要跟上）。
fn inject_bar(app: &AppHandle, shared: &Shared, webview: &tauri::Webview) {
    let (servers, active_id, channel, status) = {
        let st = shared.lock().unwrap();
        match &st.active {
            Some((id, ch)) => (st.servers.clone(), id.clone(), ch.clone(), st.status.clone()),
            None => return,
        }
    };
    let origin = app_origin(app);
    let script = control_bar(&servers, &active_id, &channel, &status, &origin);
    // 横竖屏按钮独立于底栏模板：ORIENT_JS 自己按 DOM 找设置按钮插入，
    // 即便以后底栏换成远端热更新模板，也不会把这段冲掉。
    let script = if cfg!(mobile) {
        format!("{}\n{}", script, ORIENT_JS)
    } else {
        script
    };
    let _ = webview.eval(&script);
}

/// 把某台电脑的某个页面提到最前（其余藏起来）。页面已在内存里，切换是即时的。
#[cfg(desktop)]
fn activate_view(app: &AppHandle, shared: &Shared, label: &str) -> Result<(), String> {
    hide_views(app);
    let view = app
        .get_webview(label)
        .ok_or_else(|| "窗口还没准备好".to_string())?;
    view.show().map_err(|e| e.to_string())?;
    let _ = view.set_focus();
    inject_bar(app, shared, &view);
    Ok(())
}

#[cfg(mobile)]
fn hide_views(_app: &AppHandle) {}

/// 移动端只有一个 webview，没有「切换视图」这回事。
#[cfg(mobile)]
fn activate_view(_app: &AppHandle, _shared: &Shared, _label: &str) -> Result<(), String> {
    Ok(())
}

/// 打开（或切到）某台电脑的某条线。已有页面就直接显隐，新建时才加载。
fn open_view(app: &AppHandle, shared: &Shared, id: &str, channel: &str, url: &str) -> Result<(), String> {
    let label = view_label(id, channel);
    if app.get_webview(&label).is_some() {
        return activate_view(app, shared, &label);
    }

    #[cfg(desktop)]
    {
        // 建 webview 会阻塞等主线程；命令可能就跑在主线程上，所以丢到后台线程去建。
        let app = app.clone();
        let shared = shared.clone();
        let id = id.to_string();
        let channel = channel.to_string();
        let url = url.to_string();
        std::thread::spawn(move || {
            let label = view_label(&id, &channel);
            let window = match app.get_window("main").or_else(|| app.windows().values().next().cloned()) {
                Some(w) => w,
                None => return,
            };
            let size = window
                .inner_size()
                .map(|s| s.to_logical::<f64>(window.scale_factor().unwrap_or(1.0)))
                .unwrap_or(LogicalSize::new(1024.0, 768.0));
            let parsed = match Url::parse(&url) {
                Ok(u) => u,
                Err(_) => return,
            };
            let nav_app = app.clone();
            let nav_shared = shared.clone();
            let builder = WebviewBuilder::new(label.clone(), WebviewUrl::External(parsed)).on_navigation(
                move |target| {
                    if target.scheme() != "dshpocket" {
                        return true;
                    }
                    // 页内胶囊点击：只切换视图，不导航——否则就变成重新加载了
                    let host = target.host_str().unwrap_or_default().to_string();
                    let want = target
                        .query_pairs()
                        .find(|(k, _)| k == "id")
                        .map(|(_, v)| v.to_string());
                    let app = nav_app.clone();
                    let shared = nav_shared.clone();
                    std::thread::spawn(move || match host.as_str() {
                        "list" => hide_views(&app),
                        "switch" => {
                            if let Some(id) = want {
                                let _ = connect_to(&app, shared, &id, None);
                            }
                        }
                        _ => {}
                    });
                    false
                },
            );
            match window.add_child(builder, LogicalPosition::new(0.0, 0.0), LogicalSize::new(size.width, size.height)) {
                Ok(view) => {
                    hide_views(&app);
                    let _ = view.show();
                    let _ = view.set_focus();
                }
                Err(e) => eprintln!("add_child failed: {e}"),
            }
        });
        return Ok(());
    }

    #[cfg(mobile)]
    {
        let webview = app
            .get_webview_window("main")
            .or_else(|| app.webview_windows().values().next().cloned())
            .ok_or_else(|| "找不到主窗口".to_string())?;
        let target = Url::parse(url).map_err(|e| format!("地址不合法：{e}"))?;
        if let Err(e) = webview.navigate(target) {
            eprintln!("navigate failed: {e}");
        }
        return Ok(());
    }

    #[allow(unreachable_code)]
    Ok(())
}

pub(crate) fn connect_to(app: &AppHandle, shared: Shared, id: &str, channel: Option<String>) -> Result<String, String> {
    let server = {
        let st = shared.lock().unwrap();
        st.servers.iter().find(|s| s.id == id).cloned().ok_or_else(|| "电脑不存在".to_string())?
    };

    // 已经打开过的页面：直接切过去（状态、滚动位置都还在），不必再探测或验密码
    #[cfg(desktop)]
    {
        let wanted = channel.clone().unwrap_or_default();
        for ch in ["lan", "wan"] {
            if !wanted.is_empty() && wanted != ch {
                continue;
            }
            let label = view_label(id, ch);
            if app.get_webview(&label).is_some() {
                activate_view(app, &shared, &label)?;
                {
                    let mut st = shared.lock().unwrap();
                    st.active = Some((id.to_string(), ch.to_string()));
                }
                let payload = shared.lock().unwrap().status.clone();
                let _ = app.emit("pocket://status", payload);
                return Ok(String::new());
            }
        }
    }

    let notify = |stage: &str, text: String| {
        let _ = app.emit(
            "pocket://progress",
            serde_json::json!({ "id": id, "stage": stage, "text": text }),
        );
    };

    // 每一步都往界面推一句：探测最长 3 秒，用户必须知道「现在在等什么」。
    notify("start", format!("正在连接「{}」…", server.name));
    let (mut chosen, mut url) = match channel.as_deref() {
        Some(c) => (c.to_string(), entry_url(&server, c).ok_or_else(|| format!("没有配置{}{}", if c == "wan" { "公网" } else { "内网" }, "地址"))?),
        None => {
            let lan_capable = lan_capable_now(&shared.lock().unwrap());
            let mut picked = None;
            if !server.lan_url.trim().is_empty() {
                if !lan_capable {
                    // 手机走蜂窝/离线：内网一定不可达，别让用户白等 3 秒超时
                    notify("lan-fail", "没连 Wi-Fi，直接走公网…".into());
                } else {
                    notify("lan", "正在探测内网…".into());
                    let (ok, ms, _) = probe(&server.lan_url);
                    if ok {
                        picked = Some(("lan".to_string(), ms));
                    } else {
                        notify("lan-fail", "内网不通，改试公网…".into());
                    }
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
                        notify("wan", "正在探测公网…".into());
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

    // 密码预检：插件重启、手动刷新、或换了自定义密码之后，存的 PIN 可能已经作废。
    // 先问一句再跳，别把用户丢进密码页——那看起来像「我明明配置好了」。
    if let Some(false) = pin_line_valid(&server, &chosen) {
        let other = if chosen == "wan" { "lan" } else { "wan" };
        let other_label = if other == "wan" { "公网" } else { "内网" };
        match (entry_url(&server, other), pin_line_valid(&server, other)) {
            (Some(other_url), Some(true)) => {
                notify("open", format!("这条线的密码变了，改走{other_label}…"));
                chosen = other.to_string();
                url = other_url;
            }
            _ => {
                return Err(format!(
                    "「{}」的访问密码变了。在电脑上打开 DSH Pocket 设置页，重新扫码更新这台电脑。",
                    server.name
                ));
            }
        }
    }
    notify("open", format!("正在打开（{}）…", if chosen == "wan" { "公网" } else { "内网" }));
    open_view(app, &shared, id, &chosen, &url)?;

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
    // 页面由 Rust 侧直接挂上（桌面端是独立 webview），前端不需要再跳转
    Ok(String::new())
}

/// 后台轮询：给所有电脑标线路状态；正在用公网时探测内网，通了自动切回。
fn spawn_watcher(app: AppHandle, shared: Shared) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(POLL_SECS));
        let (servers, active, lan_capable) = {
            let st = shared.lock().unwrap();
            (st.servers.clone(), st.active.clone(), lan_capable_now(&st))
        };

        let mut next_status: HashMap<String, LineStatus> = HashMap::new();
        for s in &servers {
            next_status.insert(s.id.clone(), LineStatus::probe_server(s, lan_capable));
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


/// 当前 App 版本（来自 package_info，构建时由 Cargo.toml 注入）。
#[tauri::command]
fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

/// 编译目标平台，给前端挑更新包用。横屏模式会把整个 WebView 的 UA 换成桌面 UA，
/// 单靠 navigator.userAgent 会把 Android 误判成 Windows，所以这里按 cfg!(target_os) 给真值。
#[tauri::command]
fn app_platform() -> String {
    if cfg!(target_os = "android") {
        "android"
    } else if cfg!(target_os = "ios") {
        "ios"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    }
    .to_string()
}

/// 拉一段文本（更新清单）。放在 Rust 侧是为了绕开 WebView 的 CORS：
/// 页面 origin 是 tauri://localhost，直接 fetch 远端会被拦。
#[tauri::command]
fn fetch_text(url: String, timeout_ms: Option<u64>) -> Result<String, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_millis(timeout_ms.unwrap_or(8000)))
        .build();
    let res = agent
        .get(&url)
        .set("user-agent", "DSH-Pocket-App")
        .call()
        .map_err(|e| format!("拉取失败：{e}"))?;
    res.into_string().map_err(|e| format!("读取失败：{e}"))
}

/// 交给系统打开链接：Android 上是 ACTION_VIEW（.apk 会先下载再拉起安装器）。
#[tauri::command]
fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| format!("打不开链接：{e}"))
}

/// 界面把「当前网络能不能到局域网」告诉后端：手机连蜂窝时为 false，
/// 之后所有探测与连接都直接判内网不通，并给出「没连 Wi-Fi」的原因。
#[tauri::command]
fn set_lan_capable(app: AppHandle, state: tauri::State<Shared>, capable: bool) -> bool {
    let changed = {
        let mut st = state.lock().unwrap();
        let changed = st.lan_capable != capable;
        st.lan_capable = capable;
        changed
    };
    if changed {
        let payload = state.lock().unwrap().status.clone();
        let _ = app.emit("pocket://status", payload);
    }
    capable
}

/// 立刻重探一台电脑的两条线路：新增/编辑后马上调，不必等 10 秒轮询，
/// 也不用让「打开」按钮替用户承担等待。
#[tauri::command]
fn probe_now(app: AppHandle, state: tauri::State<Shared>, id: String) -> Result<LineStatus, String> {
    let server = {
        let st = state.lock().unwrap();
        st.servers
            .iter()
            .find(|s| s.id == id)
            .cloned()
            .ok_or_else(|| "电脑不存在".to_string())?
    };
    let lan_capable = state.lock().unwrap().lan_capable;
    let ls = LineStatus::probe_server(&server, lan_capable);
    {
        let mut st = state.lock().unwrap();
        st.status.insert(id.clone(), ls.clone());
    }
    let payload = state.lock().unwrap().status.clone();
    let _ = app.emit("pocket://status", payload);
    Ok(ls)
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
    origin: &str,
) -> String {
    // 配色跟管理页同一套：奶油纸底 / 暖炭底由 prefers-color-scheme 切换，
    // 这里只引用变量，别在行内写死颜色（否则亮色 DSH 页面上会压一条黑带）。
    const BG: &str = "var(--bar-bg)";
    const FG: &str = "var(--bar-ink)";
    const DIM: &str = "var(--bar-dim)";
    const LINE: &str = "var(--bar-line)";
    const ACCENT: &str = "var(--bar-lan)"; // 内网
    const WARM: &str = "var(--bar-wan)"; // 公网

    // 一台机器一个胶囊：名字 + 它实际走的那条线的延迟。
    // 胶囊本身就是链接，横向排开就能切机器；放不下就左右滑，不必先点开下拉。
    let mut pills = String::new();
    for s in servers {
        let st = status.get(&s.id).cloned();
        let current = s.id == active_id;
        // 当前这台按真实通道；其余取「能用的里最好的」：内网优先
        let used = if current {
            if channel == "wan" { "wan" } else { "lan" }
        } else if st.as_ref().map(|x| x.lan_ok).unwrap_or(false) {
            "lan"
        } else if st.as_ref().map(|x| x.wan_ok).unwrap_or(false) {
            "wan"
        } else {
            ""
        };
        let (label, ms, tone) = match used {
            "wan" => ("公", st.as_ref().map(|x| x.wan_ms).unwrap_or(0), WARM),
            "lan" => ("内", st.as_ref().map(|x| x.lan_ms).unwrap_or(0), ACCENT),
            _ => ("", 0, DIM),
        };
        let detail = if used.is_empty() {
            "<span class=\"dm\">离线</span>".to_string()
        } else {
            format!("<span style=\"color:{tone}\">{label} {ms}ms</span>")
        };
        let class = if current { "cur" } else { "" };
        let inner = format!(
            "<span class=\"nm\">{}</span><span class=\"dm\">·</span>{detail}",
            esc_html(&s.name)
        );
        // 桌面端：链接指向 App 内部伪协议，点它只做视图切换（不重新加载）；
        // 移动端只有一个 webview，只能导航过去。
        // 离线/没探测到的机器也给可点的链接——点了会重新探一次并说清原因，
        // 比一个点不动的胶囊好（那看起来像界面卡死）。
        let href = if cfg!(desktop) {
            Some(format!("dshpocket://switch?id={}", urlencode(&s.id)))
        } else if !used.is_empty() {
            entry_url(s, used)
        } else if !s.lan_url.trim().is_empty() {
            entry_url(s, "lan")
        } else if !s.wan_url.trim().is_empty() {
            entry_url(s, "wan")
        } else {
            None
        };
        // 当前这台带 data-cur，点击由脚本拦下（不靠渲染时判断，
        // 免得状态没同步时点自己又重载一遍）
        match href {
            Some(href) => pills.push_str(&format!(
                r#"<a class="{class}" data-cur="{cur}" href="{href}" title="{title}">{inner}</a>"#,
                class = class,
                cur = if current { 1 } else { 0 },
                href = esc_attr(&href),
                title = esc_attr(&s.name),
                inner = inner,
            )),
            None => pills.push_str(&format!(
                r#"<span class="pill {class}" title="{title}">{inner}</span>"#,
                class = class,
                title = esc_attr(&s.name),
                inner = inner,
            )),
        }
    }

    // 右侧两个图标：菜单（展开/收起 DSH 自己的侧边栏）+ 设置。
    // 手机上那个侧边栏按钮常常被状态栏压住点不到，这里给一个永远够得着的入口。
    let menu = "<svg width=\"15\" height=\"15\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" \
stroke-width=\"1.7\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" \
rx=\"2\"/><path d=\"M9 4v16\"/></svg>";

    // 右侧栏快捷开关：手机上没有好地方点 DSH 自己的右栏按钮，这里补一个
    let panel = "<svg width=\"15\" height=\"15\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" \
stroke-width=\"1.7\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" \
rx=\"2\"/><path d=\"M15 4v16\"/></svg>";

    // 右侧只留一个设置图标：电脑列表 / 添加 / 改端口 / PIN 全在那一页
    let gear = "<svg width=\"15\" height=\"15\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" \
stroke-width=\"1.7\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><circle cx=\"12\" cy=\"12\" r=\"3\"/>\
<path d=\"M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 \
1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1\
-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 \
1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 \
4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 \
9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z\"/></svg>";

    // 桌面端点齿轮是「把电脑页面收起来、露出 App 列表」，同样不重新加载
    let gear_href = if cfg!(desktop) { "dshpocket://list".to_string() } else { origin.to_string() };
    let html = format!(
        "<div class=\"pbl\"><button class=\"gear\" id=\"__pocket_menu\" type=\"button\" title=\"侧边栏\" aria-label=\"侧边栏\">{menu}</button>\
<div class=\"pp\">{pills}</div></div>\
<div class=\"pbr\"><button class=\"pill dcc\" id=\"__pocket_dcc\" type=\"button\" hidden></button>\
<button class=\"gear\" id=\"__pocket_right\" type=\"button\" title=\"右侧栏\" aria-label=\"右侧栏\">{panel}</button>\
<a class=\"gear\" href=\"{origin}\" title=\"电脑列表与设置\" aria-label=\"设置\">{gear}</a></div>",
        pills = pills,
        origin = esc_attr(&gear_href),
        gear = gear,
        menu = menu,
        panel = panel,
    );

    let html_lit = serde_json::to_string(&html).unwrap_or_else(|_| "''".into());
    let css_lit = serde_json::to_string(BAR_CSS).unwrap_or_else(|_| "\"\"".into());
    let active = servers.iter().find(|s| s.id == active_id);
    let pin = active
        .map(|s| if channel == "wan" { s.wan_pin.clone() } else { s.lan_pin.clone() })
        .unwrap_or_default();
    let pin_lit = serde_json::to_string(&pin).unwrap_or_else(|_| "\"\"".into());

    // 脚本用占位符替换拼装：不再经过 format!，所以 JS 里的 {} 不用成对转义，
    // 也不需要把整段 CSS 塞进 JS 字符串字面量里——那两种写法都很容易写断。
    INJECT_JS
        .replace("__CSS__", &css_lit)
        .replace("__HTML__", &html_lit)
        .replace("__PIN__", &pin_lit)
        .replace("__BG__", BG)
        .replace("__FG__", FG)
        .replace("__LINE__", LINE)
        .replace("__ORIGIN__", &serde_json::to_string(&gear_href).unwrap_or_else(|_| "\"\"".into()))
}

/// 注入到远程页面的脚本（webview.eval 直接执行，所以这里就是普通 JS，不是字符串字面量）。
const INJECT_JS: &str = r#"
(function () {
  if (document.getElementById('__pocket_bar')) return;
  var bar = 'calc(40px + env(safe-area-inset-bottom,0px))';
  var style = document.createElement('style');
  style.id = '__pocket_bar_style';
  style.textContent = __CSS__;
  document.head.appendChild(style);

  var host = document.createElement('div');
  host.id = '__pocket_bar';
  host.style.cssText = 'position:fixed;z-index:2147483647;left:0;right:0;bottom:0;box-sizing:border-box;'
    + 'height:' + bar + ';padding:0 8px env(safe-area-inset-bottom,0px);display:flex;align-items:center;gap:6px;'
    + 'background:__BG__;color:__FG__;border-top:1px solid __LINE__;backdrop-filter:blur(10px);'
    + 'font:12px/1.3 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif';
  host.innerHTML = __HTML__;
  document.documentElement.appendChild(host);

  // 横屏：底栏上下两栏、DSH 视窗按 16:9 居中装箱。
  // 方向可能来自原生桥（点了横竖屏按钮），也可能是用户自己转了屏幕，两种都认。
  function syncLand() {
    var on = false;
    try { on = !!(window.PocketOrientation && window.PocketOrientation.isLandscape()); } catch (e) {}
    if (!on && window.matchMedia) {
      on = matchMedia('(orientation: landscape)').matches && innerWidth > innerHeight;
    }
    var h = host.offsetHeight || 44;
    document.documentElement.style.setProperty('--pocket-bar-h', h + 'px');
    document.documentElement.setAttribute('data-pocket-land', on ? '1' : '0');
    host.setAttribute('data-land', on ? '1' : '0');
  }
  syncLand();
  window.addEventListener('orientationchange', function () { setTimeout(syncLand, 150); });
  window.addEventListener('resize', function () { syncLand(); });

  // 切到别的电脑 = 整页重新加载（手机只有一个 WebView）。点了立刻盖一层说明，
  // 12 秒还没走就改成「服务器没响应」并给一条回列表的路。
  function overlay(name, origin) {
    var o = document.createElement('div');
    o.id = '__pocket_switch';
    o.innerHTML = '<div class="sp"></div><div class="t"></div>'
      + '<div class="s">手机上切换电脑要重新加载页面。</div>';
    o.querySelector('.t').textContent = '正在打开 ' + name + '…';
    document.documentElement.appendChild(o);
    setTimeout(function () {
      if (!o.parentNode) return;
      var sp = o.querySelector('.sp');
      if (sp) sp.style.display = 'none';
      o.querySelector('.t').textContent = '还在打开 ' + name + '…';
      var s = o.querySelector('.s');
      if (s) s.textContent = '服务器可能没响应，或这台电脑上的 DSH 没起来。';
      if (origin) {
        var a = document.createElement('a');
        a.className = 'a';
        a.href = origin;
        a.textContent = '回电脑列表';
        o.appendChild(a);
      }
    }, 12000);
  }

  // 点当前那台的胶囊：不重载；连点 3 下（1.5 秒内）打开调试信息。
  // Android WebView 里长按链接会被系统接管并取消 pointer 事件，
  // 所以调试入口用「连点」这种一定能收到 click 的手势。
  var tapCount = 0, tapTimer = null;
  host.addEventListener('click', function (ev) {
    var a = ev.target && ev.target.closest ? ev.target.closest('a.pill') : null;
    if (!a) return;
    var isCurrent = a.getAttribute('data-cur') === '1' || a.getAttribute('href') === location.href;
    if (isCurrent) {
      ev.preventDefault();
      tapCount++;
      if (tapTimer) clearTimeout(tapTimer);
      tapTimer = setTimeout(function () { tapCount = 0; }, 1500);
      if (tapCount >= 3) { tapCount = 0; openDebug(); }
      return;
    }
    overlay(a.getAttribute('title') || '这台电脑', __ORIGIN__);
  });

  // 调试入口：长按（600ms）或双击齿轮 → 弹出这颗页面的结构快照。
  // 手机上开不了 devtools，这是唯一能拿到现场证据的办法。
  function dbgText() {
    var out = [];
    out.push('URL: ' + location.href);
    out.push('viewport: ' + innerWidth + 'x' + innerHeight + ' dpr=' + (window.devicePixelRatio || 1));
    out.push('UA: ' + navigator.userAgent);
    var hs = document.querySelectorAll('header');
    out.push('headers: ' + hs.length);
    for (var i = 0; i < hs.length && i < 3; i++) {
      var h = hs[i], cs = getComputedStyle(h), r = h.getBoundingClientRect();
      out.push('--- header[' + i + '] class="' + h.className + '" rect='
        + [r.x, r.y, r.width, r.height].map(Math.round).join(',')
        + ' display=' + cs.display + ' cols=' + cs.gridTemplateColumns
        + ' flexDir=' + cs.flexDirection + ' pad=' + cs.padding + ' minH=' + cs.minHeight);
      var kids = h.children;
      for (var k = 0; k < kids.length; k++) {
        var c = kids[k], cr = c.getBoundingClientRect(), ccs = getComputedStyle(c);
        out.push('  child[' + k + '] <' + c.tagName.toLowerCase() + '> class="' + c.className + '" rect='
          + [cr.x, cr.y, cr.width, cr.height].map(Math.round).join(',')
          + ' display=' + ccs.display + ' pos=' + ccs.position + ' minH=' + ccs.minHeight);
      }
      out.push('  outerHTML: ' + h.outerHTML.slice(0, 1600));
    }
    out.push('[data-phase]: ' + document.querySelectorAll('[data-phase]').length);
    var mn = document.querySelectorAll('[data-mobile-nav]');
    out.push('积分面板: ' + (typeof dccDiag === 'function' ? dccDiag() : 'n/a'));
    var br = window.PocketOrientation;
    out.push('横屏桥: ' + (br ? ('有 · landscape=' + (function () { try { return br.isLandscape(); } catch (e) { return '?' + e; } })()) : '没有'));
    out.push('UA: ' + navigator.userAgent);
    out.push('视口: ' + innerWidth + 'x' + innerHeight + ' dpr=' + (window.devicePixelRatio || 1));
    out.push('[data-mobile-nav] 明细:');
    Array.prototype.forEach.call(mn, function (e) {
      var r2 = e.getBoundingClientRect(), c2 = getComputedStyle(e);
      out.push('  ' + e.getAttribute('data-mobile-nav') + ' <' + e.tagName.toLowerCase() + '> rect='
        + [r2.x, r2.y, r2.width, r2.height].map(Math.round).join(',')
        + ' display=' + c2.display + ' pos=' + c2.position);
    });
    // 屏幕最上面到 60px 之间的元素：用来找出那块空白到底是谁占的
    out.push('顶部 0-60px 内的元素:');
    var all = document.querySelectorAll('body *');
    for (var n2 = 0; n2 < all.length && n2 < 900; n2++) {
      var e2 = all[n2], r3 = e2.getBoundingClientRect(), c3 = getComputedStyle(e2);
      if (r3.height > 0 && r3.top < 60 && r3.bottom > 0 && c3.position !== 'fixed') {
        out.push('  <' + e2.tagName.toLowerCase() + '> class="' + (e2.className || '') + '" rect='
          + [r3.x, r3.y, r3.width, r3.height].map(Math.round).join(',')
          + ' padT=' + c3.paddingTop + ' marT=' + c3.marginTop + ' disp=' + c3.display);
      }
    }
    return out.join('\n');
  }

  function openDebug() {
    if (document.getElementById('__pocket_dbg')) return;
    var text = dbgText();
    var d = document.createElement('div');
    d.id = '__pocket_dbg';
    d.innerHTML = '<div class="box"><div class="hd"><b>调试信息</b>'
      + '<button type="button" class="cp">复制</button>'
      + '<button type="button" class="cl">关闭</button></div>'
      + '<pre class="tx"></pre></div>';
    d.querySelector('.tx').textContent = text;
    d.querySelector('.cl').addEventListener('click', function () { d.remove(); });
    d.querySelector('.cp').addEventListener('click', function () {
      var pre = d.querySelector('.tx');
      var sel = function () {
        var rg = document.createRange();
        rg.selectNodeContents(pre);
        var sg = window.getSelection();
        sg.removeAllRanges();
        sg.addRange(rg);
        d.querySelector('.cp').textContent = '已全选，长按复制';
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () {
          d.querySelector('.cp').textContent = '已复制';
        }, sel);
      } else { sel(); }
    });
    document.documentElement.appendChild(d);
  }

  // 页面里的浮动调试按钮：手机会议页面没有 devtools，点它把本页结构快照弹出来
  var dbgBtn = document.getElementById('__pocket_dbgbtn');
  if (!dbgBtn) {
    dbgBtn = document.createElement('button');
    dbgBtn.id = '__pocket_dbgbtn';
    dbgBtn.type = 'button';
    dbgBtn.title = '调试信息';
    dbgBtn.setAttribute('aria-label', '调试信息');
    dbgBtn.textContent = '调试';
    dbgBtn.addEventListener('click', function (ev) { ev.preventDefault(); openDebug(); });
    document.documentElement.appendChild(dbgBtn);
  }

  // 右侧栏开关：只点「可见」的那颗按钮——隐藏元素 click() 在 React 里常常什么都不发生。
  function clickLabel(labels) {
    for (var i = 0; i < labels.length; i++) {
      var list = document.querySelectorAll('button[aria-label="' + labels[i] + '"]');
      for (var j = 0; j < list.length; j++) {
        if (list[j].getClientRects().length > 0) { list[j].click(); return true; }
      }
      if (labels.length === 1 && list[0]) { list[0].click(); return true; }
    }
    return false;
  }
  // ---- 积分 / 临期：数据来自插件的 .dcc-panel（手机上它被隐藏，DOM 还在）----
  // 「完整版」：直接把插件那块面板的整棵 DOM 复制进抽屉，而不是只抽四个字段。
  // 面板平时被插件 CSS 藏在 body 上（display:none），cloneNode 拿到的仍是完整内容；
  // 复制后清掉固定定位的内联尺寸，让它按抽屉宽度自然排版。
  function dccPanel() {
    // 面板不一定挂在 body 直下（插件版本不同、可能被包进容器），这里放宽到全文档。
    return document.querySelector('.dcc-panel') || document.querySelector('body > .dcc-panel');
  }
  function dccDiag() {
    var p = dccPanel();
    var mini = document.querySelectorAll('.dcc-mini').length;
    return 'panel=' + (p ? 'yes' : 'no') + ' mini=' + mini;
  }
  function clonePanel(dir) {
    var panel = dccPanel();
    if (!panel) return null;
    var src = panel;
    // 收起状态下先把容器展开再克隆（不改原节点：克隆后单独设置）
    var copy = src.cloneNode(true);
    copy.removeAttribute('id');
    copy.removeAttribute('data-collapsed');
    copy.classList.add('ds-mirror');
    if (dir) copy.setAttribute('dir', dir);
    return copy;
  }
  function readCredits() {
    var panel = dccPanel();
    if (!panel) return [];
    var q = function (m, sel) { var e = m.querySelector(sel); return e ? (e.textContent || '').trim() : ''; };
    return [].slice.call(panel.querySelectorAll('.dcc-mini')).map(function (m) {
      return { name: q(m, '.dcc-name'), limits: [].slice.call(m.querySelectorAll('.dcc-mini-lim')).map(function (x) { return (x.textContent || '').trim(); }).filter(Boolean), credits: q(m, '.dcc-credits'), expiring: q(m, '.dcc-expiring') };
    }).filter(function (r) { return r.name; });
  }
  function expiringTotal(list) {
    var n = 0;
    list.forEach(function (r) { var v = parseFloat((r.expiring || '').replace(/[^0-9.]/g, '')); if (!isNaN(v)) n += v; });
    return n > 0 ? (Math.round(n * 100) / 100).toFixed(2) : '';
  }
  function ensureSheet() {
    var sheet = document.getElementById('__pocket_dcc_sheet');
    if (sheet) return sheet;
    sheet = document.createElement('div');
    sheet.id = '__pocket_dcc_sheet';
    sheet.innerHTML = '<div class="ds-head"><span>积分总览</span><button type="button" class="ds-x" aria-label="关闭">×</button></div><div class="ds-body"></div>';
    sheet.querySelector('.ds-x').addEventListener('click', function () { sheet.classList.remove('open'); });
    sheet.addEventListener('click', function (e) { if (e.target === sheet) sheet.classList.remove('open'); });
    document.body.appendChild(sheet);
    return sheet;
  }
  function renderSheet(list) {
    var sheet = ensureSheet();
    var body = sheet.querySelector('.ds-body');
    body.textContent = '';
    if (!list.length) {
      body.innerHTML = '<div class="ds-empty">还没拿到积分数据<br><span class="ds-diag"></span></div>';
      var diag = body.querySelector('.ds-diag');
      if (diag) diag.textContent = dccDiag();
      return;
    }
    // 优先整块镜像：名称、可用/已用、临期、重置时间等所有细节都在里面。
    var mirror = clonePanel();
    if (mirror) { body.appendChild(mirror); return; }
    list.forEach(function (r) {
      var row = document.createElement('div'); row.className = 'ds-row';
      var left = document.createElement('div'); left.className = 'ds-left';
      var nm = document.createElement('div'); nm.className = 'ds-name'; nm.textContent = r.name;
      var lim = document.createElement('div'); lim.className = 'ds-lim'; lim.textContent = r.limits.join(' · ');
      left.appendChild(nm); if (lim.textContent) left.appendChild(lim);
      var right = document.createElement('div'); right.className = 'ds-right';
      var cr = document.createElement('div'); cr.className = 'ds-credits'; cr.textContent = r.credits || '—';
      right.appendChild(cr);
      if (r.expiring) { var ex = document.createElement('div'); ex.className = 'ds-exp'; ex.textContent = '临期 ' + r.expiring; right.appendChild(ex); }
      row.appendChild(left); row.appendChild(right);
      body.appendChild(row);
    });
  }
  var dccBtn = document.getElementById('__pocket_dcc');
  function refreshDcc() {
    if (!dccBtn) return;
    var list = readCredits();
    var total = expiringTotal(list);
    // 拿不到数据也把按钮留在底栏：让人知道有这个地方，点开还能看到为什么没有。
    dccBtn.hidden = false;
    dccBtn.textContent = total ? '临期 ' + total : '积分';
    dccBtn.setAttribute('data-dcc', String(list.length));
    dccBtn.setAttribute('data-total', total);
  }
  if (dccBtn) {
    dccBtn.addEventListener('click', function (ev) {
      ev.preventDefault();
      var list = readCredits();
      renderSheet(list);
      ensureSheet().classList.add('open');
    });
    refreshDcc();
    setInterval(function () { if (!document.hidden) refreshDcc(); }, 3000);
  }

  var rb = document.getElementById('__pocket_right');
  if (rb) rb.addEventListener('click', function (ev) {
    ev.preventDefault();
    // 开合状态以右栏实际宽度为准（属性是滞后的镜像）；宽度读不到时退一步看
    // 「打开」那颗按钮是否可见——实测展开时它是不可见的。只切换一次，
    // 不做反向重试（重试会在动画未结束时把刚打开的栏又关回去）。
    var col = document.querySelector('[data-rightbar-col]');
    var w = col ? col.getBoundingClientRect().width : 0;
    var open = w > 4;
    if (!open) {
      var openBtn = [].slice.call(document.querySelectorAll('button[aria-label="打开右侧边栏"], button[aria-label="展开右侧栏"]'))
        .some(function (b) { return b.getClientRects().length > 0; });
      open = !openBtn;
    }
    if (open) {
      if (!clickLabel(['收起右侧栏', '收起右侧边栏'])) clickLabel(['打开右侧边栏', '展开右侧栏']);
    } else {
      if (!clickLabel(['打开右侧边栏', '展开右侧栏'])) clickLabel(['收起右侧栏', '收起右侧边栏']);
    }
  });

  var mb = document.getElementById('__pocket_menu');
  if (mb) mb.addEventListener('click', function (ev) {
    ev.preventDefault();
    var t = document.querySelector('[data-mobile-nav="toggle"]');
    if (t && typeof t.click === 'function') { t.click(); return; }
    var f = document.querySelector('[data-mobile-nav="frame"]') || document.querySelector('[data-sidebar-collapsed]');
    if (f) f.toggleAttribute('data-sidebar-collapsed');
  });

  // 万一还是落到 pocket 密码页：直接填好当前线路的 PIN 并提交，用户不该再手输一遍。
  var pin = __PIN__;
  if (pin) {
    var pw = document.getElementById('current-password') || document.querySelector('input[type=password]');
    var fm = pw && pw.form ? pw.form : document.querySelector('form[action*="pocket-login"]');
    if (pw && fm && !pw.value) {
      pw.value = pin;
      pw.dispatchEvent(new Event('input', { bubbles: true }));
      try { if (fm.requestSubmit) fm.requestSubmit(); else fm.submit(); } catch (e) {}
    }
  }
})();
"#;

/// 底栏与页面布局的样式：整段序列化成 JS 字符串注入，因此这里可以正常换行、写引号。
const BAR_CSS: &str = r#"
#__pocket_bar{--bar-bg:rgba(240,238,230,.94);--bar-ink:#141413;--bar-dim:#6f6b62;--bar-line:#e2ddd0;--bar-lan:#3f7a5a;--bar-wan:#a06f2c;--bar-wash:rgba(217,119,87,.12);--bar-wan-wash:rgba(160,111,44,.10);--bar-current:rgba(20,20,19,.05)}
@media (prefers-color-scheme:dark){#__pocket_bar{--bar-bg:rgba(38,38,36,.96);--bar-ink:#f5f4ef;--bar-dim:#a9a69b;--bar-line:#3a3a36;--bar-lan:#7fb894;--bar-wan:#d9ac6d;--bar-wash:rgba(224,138,103,.16);--bar-wan-wash:rgba(217,172,109,.14);--bar-current:rgba(245,244,239,.07)}}
html,body{height:100% !important;overflow:hidden !important}
body{padding-bottom:calc(40px + env(safe-area-inset-bottom,0px)) !important;box-sizing:border-box !important}
#root{height:100% !important;max-height:100% !important;box-sizing:border-box !important}
#root>*{height:100% !important;max-height:100% !important}
#__pocket_bar{display:flex;align-items:center;gap:6px}
#__pocket_bar .pp{display:flex;align-items:center;gap:8px;min-width:0;flex:1 1 auto;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;-webkit-overflow-scrolling:touch}
#__pocket_bar .pp::-webkit-scrollbar{display:none}
#__pocket_bar .pp a,#__pocket_bar .pp .pill{flex:0 0 auto;display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:999px;border:1px solid var(--bar-line);color:var(--bar-ink);text-decoration:none;font-size:12px;line-height:1.4;white-space:nowrap}
#__pocket_bar .pp .cur{background:var(--bar-current);font-weight:600}
#__pocket_bar .pp a[data-cur="1"]{cursor:default}
#__pocket_bar .pp .nm{max-width:7.5em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#__pocket_bar .pp .dm{color:var(--bar-dim)}
#__pocket_bar .pp .pill{opacity:.6}
#__pocket_bar .pill.dcc{margin-left:4px;flex:0 0 auto;border:1px solid var(--bar-wash);background:var(--bar-wash);color:var(--bar-ink);padding:2px 8px;border-radius:999px;font-size:11px;line-height:1.6;cursor:pointer;-webkit-tap-highlight-color:transparent}
#__pocket_bar .pill.dcc[hidden]{display:none!important}
:root{--pocket-bar-h:calc(40px + env(safe-area-inset-bottom,0px))}
#__pocket_bar .pbl{display:flex;align-items:center;gap:6px;flex:1;min-width:0}
#__pocket_bar .pbr{display:flex;align-items:center;gap:6px;flex:0 0 auto}
/* 横屏：底栏一分为二，左右各占一半（左侧 = 菜单 + 电脑胶囊，右侧 = 积分/右栏/横竖屏/设置） */
#__pocket_bar[data-land="1"] .pbl{flex:1 1 50%;max-width:50%}
#__pocket_bar[data-land="1"] .pbr{flex:1 1 50%;max-width:50%;justify-content:flex-end}
/* 横屏：DSH 视窗居中并按 16:9 装箱（留出底栏高度），外面露出底色 */
html[data-pocket-land="1"] body{overflow:hidden !important;background:#0b0b0a !important}
html[data-pocket-land="1"] body > #root,
html[data-pocket-land="1"] body > .PIRFFq_frame{
  position:fixed !important;left:50% !important;top:50% !important;transform:translate(-50%,-50%) !important;
  width:min(100vw, calc((100vh - var(--pocket-bar-h)) * 16 / 9)) !important;
  height:min(calc(100vh - var(--pocket-bar-h)), calc(100vw * 9 / 16)) !important;
  max-width:none !important;max-height:none !important;margin:0 !important;
  border-radius:10px;overflow:hidden !important;
  box-shadow:0 10px 40px rgba(0,0,0,.45);
}
#__pocket_dcc_sheet{position:fixed;top:0;right:0;bottom:0;width:min(86vw,340px);background:rgba(250,249,245,.985);color:#141413;border-left:1px solid #e2ddd0;z-index:1300;transform:translateX(101%);transition:transform .22s ease;display:flex;flex-direction:column;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px);font-size:13px}
#__pocket_dcc_sheet.open{transform:translateX(0)}
@media (prefers-color-scheme:dark){#__pocket_dcc_sheet{background:rgba(38,38,36,.985);color:#f5f4ef;border-left-color:#3a3a36}}
#__pocket_dcc_sheet .ds-head{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid rgba(128,128,128,.22);font-weight:600}
#__pocket_dcc_sheet .ds-x{border:0;background:none;color:inherit;font-size:18px;line-height:1;padding:2px 6px;cursor:pointer;opacity:.65}
#__pocket_dcc_sheet .ds-body{overflow:auto;padding:4px 2px}
#__pocket_dcc_sheet .ds-body{padding:0}
#__pocket_dcc_sheet .ds-mirror{position:static!important;left:auto!important;right:auto!important;top:auto!important;bottom:auto!important;width:auto!important;max-width:none!important;max-height:none!important;height:auto!important;margin:0!important;padding:0!important;background:transparent!important;border:0!important;box-shadow:none!important;transform:none!important;overflow:visible!important;font-size:13px}
#__pocket_dcc_sheet .ds-mirror [style]{max-height:none!important}
#__pocket_dcc_sheet .ds-mirror *{max-width:100%!important;box-sizing:border-box}
#__pocket_dcc_sheet .ds-mirror button{cursor:pointer}
#__pocket_dcc_sheet .ds-empty{padding:18px 14px;opacity:.6}
#__pocket_dcc_sheet .ds-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;border-bottom:1px solid rgba(128,128,128,.14)}
#__pocket_dcc_sheet .ds-left{min-width:0}
#__pocket_dcc_sheet .ds-name{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#__pocket_dcc_sheet .ds-lim{font-size:11px;opacity:.62;margin-top:2px}
#__pocket_dcc_sheet .ds-right{text-align:right;white-space:nowrap}
#__pocket_dcc_sheet .ds-credits{font-variant-numeric:tabular-nums}
#__pocket_dcc_sheet .ds-exp{font-size:11px;color:#c2603f;margin-top:2px}
@media (prefers-color-scheme:dark){#__pocket_dcc_sheet .ds-exp{color:#e08a67}}
#__pocket_bar .gear{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:9px;border:0;background:none;padding:0;color:var(--bar-dim);text-decoration:none;cursor:pointer;-webkit-tap-highlight-color:transparent}
#__pocket_bar .gear:active{color:var(--bar-ink)}
/* 会话头：不靠 grid，直接 flex 竖排两行——[标题 + 右侧图标]、[视图 tab]。
   Android WebView 会把空的 leading 单元也算成一行，标题因此被挤到第二行。
   这一条放在 App 侧注入，远端那台机器插件版本旧也能修好。 */
[data-phase] header{display:flex !important;flex-direction:column !important;align-items:stretch !important;gap:4px !important;padding:6px 10px 0 !important;grid-template-columns:none !important;grid-template-rows:none !important}
[data-phase] header > [class*=_headerLeading]{display:none !important}
[data-phase] header > :first-child{min-height:0 !important;padding:0 !important}
[data-phase] header [class*=_titleRow]{width:100% !important;box-sizing:border-box !important;padding:0 !important;min-width:0 !important}
[data-phase] header [class*=_tabs]{width:100% !important;min-width:0 !important}
[data-mobile-nav=toggle]{display:none !important}
/* 顶上那块空白：Android 上会话头里有个空单元 + 大 padding，标题被顶下去。
   这里把 header 的最小高度和外层间距一起压掉，并隐藏所有「只有按钮没有文字」
   的首个子单元（侧边栏按钮那条）。 */
[data-phase] header{min-height:0 !important;margin-top:0 !important}
[data-phase] header > *{min-height:0 !important}
[data-phase] header > [class*=_headerLeading]{display:none !important}
header > [data-mobile-nav=toggle]{display:none !important}
[class*=_headerLeading] button{display:none !important}

/* 切换电脑时的遮罩：手机上切换=整页重载，先给一层说明，别让人以为点坏了 */
#__pocket_switch{position:fixed;z-index:2147483646;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;background:var(--bar-bg);color:var(--bar-ink);font:14px/1.6 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;backdrop-filter:blur(4px);text-align:center;padding:24px}
#__pocket_switch .t{font-size:15px;font-weight:600}
#__pocket_switch .s{color:var(--bar-dim);font-size:12px;max-width:17em}
#__pocket_switch .sp{width:22px;height:22px;border-radius:50%;border:2px solid var(--bar-line);border-top-color:var(--bar-dim);animation:__pocket_spin .8s linear infinite}
#__pocket_switch .a{margin-top:4px;color:var(--bar-dim);font-size:12px;text-decoration:underline}
@keyframes __pocket_spin{to{transform:rotate(360deg)}}
/* 调试层：长按/双击齿轮打开，手机上唯一能拿到结构证据的入口 */
/* AppFrame 自己还留了一份 42px 的安全区上内边距；App 已关 edge-to-edge，
   页面本来就在状态栏下面，这份是白送的空白，一并清零 */
@media (max-width:1023px){
  [data-mobile-nav="frame"]{padding-top:0 !important}
  [data-mobile-nav="frame"] > [class*="_sidebarCol"]{padding-top:0 !important}
}
#__pocket_dbgbtn{position:fixed;z-index:2147483645;right:8px;bottom:calc(40px + env(safe-area-inset-bottom,0px) + 8px);min-width:34px;height:26px;padding:0 8px;border-radius:8px;border:1px solid var(--bar-line);background:var(--bar-bg);color:var(--bar-dim);font:11px/26px -apple-system,system-ui;opacity:.55}
#__pocket_dbgbtn:active{opacity:1}
#__pocket_dbg{position:fixed;z-index:2147483647;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:flex-end;padding:10px}
#__pocket_dbg .box{background:var(--bar-bg);color:var(--bar-ink);border:1px solid var(--bar-line);border-radius:12px;width:100%;max-height:78vh;display:flex;flex-direction:column;overflow:hidden}
#__pocket_dbg .hd{display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid var(--bar-line);font-size:13px}
#__pocket_dbg .hd b{flex:1 1 auto}
#__pocket_dbg .hd button{font:12px/1 -apple-system,system-ui;padding:5px 9px;border-radius:7px;border:1px solid var(--bar-line);background:none;color:var(--bar-ink)}
#__pocket_dbg .tx{margin:0;padding:10px;overflow:auto;font:11px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap;word-break:break-all;-webkit-user-select:text;user-select:text}
"#;

/// 横竖屏切换按钮：独立于底栏模板注入，按 DOM 找到「设置」齿轮再插到它前面。
/// 移动端才有意义（桌面端没有 window.PocketOrientation，脚本直接返回）。
/// 之所以不写进 INJECT_JS：底栏脚本以后可能换成远端热更新模板，按钮会跟着被冲掉。
const ORIENT_JS: &str = r##"
(function () {
  try {
    var bridge = window.PocketOrientation;
    if (!bridge) return;                        // 非 Android / 旧版 App：不插按钮
    var bar = document.getElementById('__pocket_bar');
    if (!bar || document.getElementById('__pocket_orient')) return;
    var gear = bar.querySelector('a.gear[aria-label="设置"]') || bar.querySelector('a.gear');
    if (!gear) return;

    var btn = document.createElement('button');
    btn.id = '__pocket_orient';
    btn.className = 'gear';                     // 复用底栏 .gear 样式，不用另配 CSS
    btn.type = 'button';

    // 手机 + 旋转箭头：横屏时把手机画成躺倒的
    function svg(landscape) {
      var rect = landscape
        ? '<rect x="2" y="7" width="20" height="10" rx="2"/>'
        : '<rect x="7" y="2" width="10" height="20" rx="2"/>';
      return '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
        + 'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'
        + rect
        + '<path d="M17 3.5A8 8 0 0 1 20.5 7"/><path d="M20.5 3.5v3.5H17"/>'
        + '</svg>';
    }
    function sync() {
      var on = false;
      try { on = !!bridge.isLandscape(); } catch (e) {}
      btn.innerHTML = svg(on);
      btn.setAttribute('aria-label', on ? '切换到竖屏' : '切换到横屏');
      btn.title = on
        ? '横屏模式（电脑版页面）：点此切回竖屏'
        : '竖屏模式：点此切横屏并使用电脑版页面';
    }
    btn.addEventListener('click', function () {
      try { bridge.toggle(); } catch (e) {}      // 原生侧会重载页面，图标由下次注入同步
    });
    gear.parentNode.insertBefore(btn, gear);     // 设置按钮旁
    sync();
  } catch (e) { if (window.console) console.warn('pocket orient failed', e); }
})();
"##;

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
        .plugin(tauri_plugin_opener::init())
        .manage(shared.clone())
        .invoke_handler(tauri::generate_handler![
            list_servers,
            save_server,
            delete_server,
            status_all,
            connect,
            probe_now,
            set_lan_capable,
            app_version,
            app_platform,
            fetch_text,
            open_external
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
            inject_bar(&app, &shared, webview);
        })
        .run(tauri::generate_context!())
        .expect("启动 DSH Pocket 失败");
}




