// 嵌入模式的本机反代：把面板与每台被嵌入的电脑都放到 127.0.0.1 这个 site 下。
//
// 为什么需要：面板页在 tauri.localhost，iframe 指向 http://192.168.x.x:3081，
// 两者跨站，SameSite=Lax 的登录 cookie 不会被带上；改 SameSite=None 又要 Secure，
// 局域网明文 http 会被 Chromium 直接拒收。127.0.0.1 的不同端口仍是同一个 site
//（IP 做 site 时端口不算），于是浏览器的同站 cookie 能正常往返。
//
// 边界：反代只监听 loopback，只转发到地址簿里的内网 http 线路；公网 https 线路
// 不参与（字节级转发不能终结 TLS）。鉴权仍由上游的 PIN 决定，这里只负责把 PIN
// 送到上游并在每个请求上归一化 cookie——同一 site 下所有机器共用一个 cookie 名，
// 不归一化就会互相顶掉。

use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::io::{self, ErrorKind, Read, Write};
use std::net::{Ipv4Addr, Shutdown, TcpListener, TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde_json::json;
use tauri::AppHandle;

use crate::Server;

/// 上游认的登录 cookie 名。JS 侧的 `lib/proxy.mjs` 是唯一家，这里是它的消费者。
pub const TOKEN_COOKIE: &str = "dsh_pocket_token";

/// 本机端口区间：机器反代与面板静态服务都从这里分配。
pub const EMBED_PORT_BASE: u16 = 39000;
pub const EMBED_PORT_SPAN: u16 = 1000;

/// 面板静态服务从区间顶部往下找，尽量不和机器抢端口。
const PANEL_PORT_START: u16 = EMBED_PORT_BASE + EMBED_PORT_SPAN - 1;

const LOOPBACK: Ipv4Addr = Ipv4Addr::LOCALHOST;

/// 一条内网 http 上游：地址、端口，以及这台机器的 PIN。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Upstream {
    pub host: String,
    pub port: u16,
    pub token: String,
}

fn preferred_port(id: &str) -> u16 {
    let mut h = DefaultHasher::new();
    id.hash(&mut h);
    EMBED_PORT_BASE + (h.finish() % EMBED_PORT_SPAN as u64) as u16
}

/// 给一台机器分配本机端口：同一 id 每次都从同一个起点开始，冲突时向后顺延。
pub fn embed_port_for(id: &str, taken: &BTreeSet<u16>) -> Option<u16> {
    if id.is_empty() {
        return None;
    }
    let start = preferred_port(id);
    let offset = (start - EMBED_PORT_BASE) as u32;
    for i in 0..EMBED_PORT_SPAN as u32 {
        let port = EMBED_PORT_BASE + ((offset + i) % EMBED_PORT_SPAN as u32) as u16;
        if !taken.contains(&port) {
            return Some(port);
        }
    }
    None
}

/// 解析地址簿里的内网线路。只接受 http://，公网 https 线路返回 None。
pub fn parse_http_upstream(url: &str) -> Option<(String, u16)> {
    let trimmed = url.trim();
    let Some(scheme) = trimmed.get(..7) else {
        return None;
    };
    if !scheme.eq_ignore_ascii_case("http://") {
        return None;
    }
    let rest = &trimmed[7..];
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let (host, port) = if authority.starts_with('[') {
        let end = authority.find(']')?;
        let host = &authority[1..end];
        let tail = &authority[end + 1..];
        let port = if tail.is_empty() {
            80
        } else {
            tail.strip_prefix(':')?.parse::<u16>().ok()?
        };
        (host.to_string(), port)
    } else if let Some((host, port)) = authority.rsplit_once(':') {
        if host.is_empty() {
            return None;
        }
        (host.to_string(), port.parse::<u16>().ok()?)
    } else {
        (authority.to_string(), 80)
    };
    if host.is_empty() || port == 0 {
        return None;
    }
    Some((host, port))
}

/// 由地址簿的内网线路与 PIN 组装反代目标；缺 PIN 时返回 None（没法替用户登录）。
pub fn upstream_for(url: &str, pin: &str) -> Option<Upstream> {
    let token = pin.trim().to_string();
    if token.is_empty() {
        return None;
    }
    let (host, port) = parse_http_upstream(url)?;
    Some(Upstream { host, port, token })
}

fn target_has_token(target: &str) -> bool {
    let Some((_, query)) = target.split_once('?') else {
        return false;
    };
    query.split('&').any(|pair| {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        key == "token" && !value.is_empty()
    })
}

fn append_token(target: &str, token: &str) -> String {
    let sep = if !target.contains('?') {
        "?"
    } else if target.ends_with('?') || target.ends_with('&') {
        ""
    } else {
        "&"
    };
    format!("{target}{sep}token={}", crate::urlencode(token))
}

fn cookie_value<'a>(value: &'a str, name: &str) -> Option<&'a str> {
    value.split(';').find_map(|pair| {
        let (key, val) = pair.trim().split_once('=')?;
        (key == name).then_some(val)
    })
}

/// 同站下所有机器共用一个 cookie 名：把上游旧值换成这台机器的 PIN，其余原样保留。
fn merge_cookie(value: &str, token: &str) -> String {
    let mut pairs: Vec<String> = value
        .split(';')
        .map(str::trim)
        .filter(|pair| !pair.is_empty())
        .filter(|pair| pair.split_once('=').map(|(k, _)| k != TOKEN_COOKIE).unwrap_or(true))
        .map(str::to_string)
        .collect();
    pairs.push(format!("{TOKEN_COOKIE}={token}"));
    pairs.join("; ")
}

/// 请求头改写：只在首次请求时补 `?token=`，并把 Host 与登录 cookie 归一化。
///
/// 注意 **Origin / Referer 一律原样转发**：上游就是拿它们判断请求来自哪个页面，
/// 这里改写成别的值反而会触发上游的跨站校验；反代能成立的前提是浏览器认为
/// 「面板与上游同 site」，与这两个头无关。
pub fn rewrite_request_head(head: &str, upstream: &Upstream) -> String {
    let (block, tail) = match head.find("\r\n\r\n") {
        Some(i) => (&head[..i], &head[i..]),
        None => (head, ""),
    };
    let mut lines = block.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let headers: Vec<&str> = lines.collect();

    let mut has_cookie_token = false;
    let mut cookie_values: Vec<&str> = Vec::new();
    for line in &headers {
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("cookie") {
                cookie_values.push(value.trim());
                if cookie_value(value, TOKEN_COOKIE).is_some() {
                    has_cookie_token = true;
                }
            }
        }
    }

    let mut out = String::new();
    out.push_str(&rewrite_request_line(request_line, upstream, has_cookie_token));
    out.push_str("\r\n");

    let mut host_written = false;
    let mut cookie_written = false;
    for line in &headers {
        if let Some((name, _)) = line.split_once(':') {
            let lower = name.trim().to_ascii_lowercase();
            if lower == "host" {
                if !host_written {
                    out.push_str(&format!("Host: {}:{}\r\n", upstream.host, upstream.port));
                    host_written = true;
                }
                continue;
            }
            if lower == "cookie" {
                if !cookie_written {
                    let merged = merge_cookie(&cookie_values.join("; "), &upstream.token);
                    out.push_str(&format!("Cookie: {merged}\r\n"));
                    cookie_written = true;
                }
                continue;
            }
        }
        out.push_str(line);
        out.push_str("\r\n");
    }
    if !host_written {
        out.push_str(&format!("Host: {}:{}\r\n", upstream.host, upstream.port));
    }
    if !cookie_written {
        out.push_str(&format!("Cookie: {TOKEN_COOKIE}={}\r\n", upstream.token));
    }
    out.push_str(tail);
    out
}

fn rewrite_request_line(line: &str, upstream: &Upstream, has_cookie_token: bool) -> String {
    let mut parts = line.splitn(3, ' ');
    let (Some(method), Some(target), Some(version)) = (parts.next(), parts.next(), parts.next()) else {
        return line.to_string();
    };
    let inject = !has_cookie_token && !target_has_token(target);
    let target = if inject { append_token(target, &upstream.token) } else { target.to_string() };
    format!("{method} {target} {version}")
}

// ---------- 监听与字节转发 ----------

fn bind_from(start: u16, taken: &BTreeSet<u16>, downward: bool) -> io::Result<Option<(u16, TcpListener)>> {
    let span = EMBED_PORT_SPAN;
    let offset = start.saturating_sub(EMBED_PORT_BASE).min(span - 1);
    for i in 0..span {
        let port = if downward {
            EMBED_PORT_BASE + ((offset + span - 1 - i) % span)
        } else {
            EMBED_PORT_BASE + ((offset + i) % span)
        };
        if taken.contains(&port) {
            continue;
        }
        match TcpListener::bind((LOOPBACK, port)) {
            Ok(listener) => return Ok(Some((port, listener))),
            Err(e) if e.kind() == ErrorKind::AddrInUse => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(None)
}

fn bind_machine(id: &str, taken: &BTreeSet<u16>) -> io::Result<Option<(u16, TcpListener)>> {
    let Some(start) = embed_port_for(id, taken) else {
        return Ok(None);
    };
    bind_from(start, taken, false)
}

fn read_head(stream: &mut TcpStream) -> io::Result<(String, Vec<u8>)> {
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let end = pos + 4;
            let head = String::from_utf8_lossy(&buf[..end]).into_owned();
            return Ok((head, buf[end..].to_vec()));
        }
        if buf.len() > 64 * 1024 {
            return Err(io::Error::new(ErrorKind::InvalidData, "请求头过大"));
        }
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            return Ok((String::from_utf8_lossy(&buf).into_owned(), Vec::new()));
        }
        buf.extend_from_slice(&chunk[..n]);
    }
}

fn connect_upstream(upstream: &Upstream) -> io::Result<TcpStream> {
    let addrs = (upstream.host.as_str(), upstream.port).to_socket_addrs()?;
    let mut last: Option<io::Error> = None;
    for addr in addrs {
        match TcpStream::connect_timeout(&addr, Duration::from_secs(3)) {
            Ok(stream) => return Ok(stream),
            Err(e) => last = Some(e),
        }
    }
    Err(last.unwrap_or_else(|| io::Error::new(ErrorKind::AddrNotAvailable, "解析不到上游地址")))
}

fn handle_machine_conn(mut client: TcpStream, upstream: &Upstream) -> io::Result<()> {
    client.set_nodelay(true).ok();
    let (head, rest) = read_head(&mut client)?;
    if head.is_empty() {
        return Ok(());
    }
    let rewritten = rewrite_request_head(&head, upstream);
    let mut server = connect_upstream(upstream)?;
    server.set_nodelay(true).ok();
    server.write_all(rewritten.as_bytes())?;
    if !rest.is_empty() {
        server.write_all(&rest)?;
    }
    server.flush().ok();

    let mut client_read = client.try_clone()?;
    let mut server_read = server.try_clone()?;
    let mut client_write = client;
    let mut server_write = server;
    let upstream_to_client = std::thread::spawn(move || {
        let _ = io::copy(&mut server_read, &mut client_write);
        let _ = client_write.shutdown(Shutdown::Both);
    });
    let _ = io::copy(&mut client_read, &mut server_write);
    let _ = server_write.shutdown(Shutdown::Both);
    let _ = upstream_to_client.join();
    Ok(())
}

fn serve_machine(listener: TcpListener, upstream: Upstream, stop: Arc<AtomicBool>) {
    listener.set_nonblocking(true).ok();
    while !stop.load(Ordering::Relaxed) {
        match listener.accept() {
            Ok((client, _)) => {
                let upstream = upstream.clone();
                std::thread::spawn(move || {
                    if let Err(e) = handle_machine_conn(client, &upstream) {
                        eprintln!("嵌入反代连接结束：{e}");
                    }
                });
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(100)),
            Err(_) => break,
        }
    }
}

// ---------- 面板页静态服务 ----------
//
// 面板必须和 iframe 同 site，而 Tauri 自己的页面在 tauri.localhost：把打包好的
// 前端资源用同一套 loopback 监听再伺服一遍，页面就从 127.0.0.1 打开。

fn tauri_origin() -> &'static str {
    if cfg!(any(windows, target_os = "android", target_os = "ios")) {
        "http://tauri.localhost"
    } else {
        "tauri://localhost"
    }
}

fn percent_decode(path: &str) -> String {
    let bytes = path.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(b) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn panel_boot_script() -> String {
    format!(
        "<script>window.__POCKET_PANEL__=true;window.__POCKET_PANEL_FALLBACK__=\"{}\";</script>",
        tauri_origin()
    )
}

fn inject_panel_boot(body: &[u8]) -> Vec<u8> {
    let text = String::from_utf8_lossy(body);
    let script = panel_boot_script();
    if let Some(pos) = text.find("</head>") {
        let mut out = String::with_capacity(text.len() + script.len());
        out.push_str(&text[..pos]);
        out.push_str(&script);
        out.push_str(&text[pos..]);
        return out.into_bytes();
    }
    let mut out = script.into_bytes();
    out.extend_from_slice(body);
    out
}

fn panel_response(status: &str, mime: &str, body: &[u8], head_only: bool) -> Vec<u8> {
    let mut out = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    )
    .into_bytes();
    if !head_only {
        out.extend_from_slice(body);
    }
    out
}

fn handle_panel_conn(mut client: TcpStream, app: &AppHandle) -> io::Result<()> {
    client.set_nodelay(true).ok();
    let (head, _) = read_head(&mut client)?;
    let request_line = head.lines().next().unwrap_or("");
    let mut parts = request_line.split(' ');
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("/");
    if method != "GET" && method != "HEAD" {
        client.write_all(&panel_response("405 Method Not Allowed", "text/plain; charset=utf-8", b"method not allowed", false))?;
        return Ok(());
    }
    let path = target.split('?').next().unwrap_or("/");
    let decoded = percent_decode(path);
    let key = if decoded.is_empty() || decoded == "/" {
        "index.html".to_string()
    } else {
        decoded.trim_start_matches('/').to_string()
    };
    let Some(asset) = app.asset_resolver().get(key.clone()) else {
        client.write_all(&panel_response("404 Not Found", "text/plain; charset=utf-8", b"not found", method == "HEAD"))?;
        return Ok(());
    };
    let body = if key == "index.html" || key.ends_with("/index.html") {
        inject_panel_boot(asset.bytes())
    } else {
        asset.bytes().to_vec()
    };
    client.write_all(&panel_response("200 OK", asset.mime_type(), &body, method == "HEAD"))?;
    Ok(())
}

fn serve_panel(listener: TcpListener, app: AppHandle, stop: Arc<AtomicBool>) {
    listener.set_nonblocking(true).ok();
    while !stop.load(Ordering::Relaxed) {
        match listener.accept() {
            Ok((client, _)) => {
                let app = app.clone();
                std::thread::spawn(move || {
                    if let Err(e) = handle_panel_conn(client, &app) {
                        eprintln!("面板静态服务连接结束：{e}");
                    }
                });
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(100)),
            Err(_) => break,
        }
    }
}

// ---------- 进程内登记表 ----------

struct Running {
    port: u16,
    upstream: Upstream,
    stop: Arc<AtomicBool>,
}

struct PanelRunning {
    port: u16,
    stop: Arc<AtomicBool>,
}

#[derive(Default)]
struct Registry {
    machines: Mutex<HashMap<String, Running>>,
    panel: Mutex<Option<PanelRunning>>,
}

fn registry() -> &'static Registry {
    static REGISTRY: OnceLock<Registry> = OnceLock::new();
    REGISTRY.get_or_init(Registry::default)
}

/// 按当前地址簿对齐反代：新增、地址变更、删除都在这里收敛；返回 id → 实际端口。
pub fn sync(app: &AppHandle, servers: &[Server]) -> HashMap<String, u16> {
    let mut desired: Vec<(String, Upstream)> = Vec::new();
    for s in servers {
        if let Some(upstream) = upstream_for(&s.lan_url, &s.lan_pin) {
            desired.push((s.id.clone(), upstream));
        }
    }

    let reg = registry();
    let mut running = reg.machines.lock().unwrap_or_else(|e| e.into_inner());
    let wanted: HashSet<&String> = desired.iter().map(|(id, _)| id).collect();
    let stale: Vec<String> = running.keys().filter(|id| !wanted.contains(id)).cloned().collect();
    for id in stale {
        if let Some(old) = running.remove(&id) {
            old.stop.store(true, Ordering::Relaxed);
        }
    }

    for (id, upstream) in desired {
        if let Some(existing) = running.get(&id) {
            if existing.upstream == upstream {
                continue;
            }
            if let Some(old) = running.remove(&id) {
                old.stop.store(true, Ordering::Relaxed);
            }
        }
        let taken: BTreeSet<u16> = running.values().map(|r| r.port).collect();
        match bind_machine(&id, &taken) {
            Ok(Some((port, listener))) => {
                let stop = Arc::new(AtomicBool::new(false));
                let thread_stop = stop.clone();
                let upstream_for_thread = upstream.clone();
                std::thread::spawn(move || serve_machine(listener, upstream_for_thread, thread_stop));
                running.insert(id, Running { port, upstream, stop });
            }
            Ok(None) => eprintln!("嵌入反代端口已用尽，跳过机器 {id}"),
            Err(e) => eprintln!("嵌入反代启动失败（{id}）：{e}"),
        }
    }

    let _ = app;
    running.iter().map(|(id, r)| (id.clone(), r.port)).collect()
}

/// 起面板静态服务；已在跑就直接复用。返回实际端口。
pub fn start_panel(app: AppHandle) -> Option<u16> {
    let reg = registry();
    let mut panel = reg.panel.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(p) = panel.as_ref() {
        return Some(p.port);
    }
    let taken: BTreeSet<u16> = reg
        .machines
        .lock()
        .map(|m| m.values().map(|r| r.port).collect())
        .unwrap_or_default();
    let (port, listener) = bind_from(PANEL_PORT_START, &taken, true).ok().flatten()?;
    let stop = Arc::new(AtomicBool::new(false));
    let thread_stop = stop.clone();
    std::thread::spawn(move || serve_panel(listener, app, thread_stop));
    *panel = Some(PanelRunning { port, stop });
    Some(port)
}

pub fn stop_panel() {
    let reg = registry();
    if let Ok(mut panel) = reg.panel.lock() {
        if let Some(running) = panel.take() {
            running.stop.store(true, Ordering::Relaxed);
        }
    }
}

pub fn panel_url() -> Option<String> {
    let reg = registry();
    let panel = reg.panel.lock().ok()?;
    panel.as_ref().map(|p| format!("http://{LOOPBACK}:{}/", p.port))
}

/// 这个 URL 是不是我们自己伺服的面板页（on_page_load 据此跳过远程页注入）。
pub fn is_panel_url(url: &str) -> bool {
    panel_url().map(|base| url.starts_with(base.as_str())).unwrap_or(false)
}

/// 前端拿反代状态：面板地址 + 每台机器实际端口。没有内网 http 线路的机器不会出现。
pub fn state_json(servers: &[Server]) -> serde_json::Value {
    let reg = registry();
    let mut ports: HashMap<String, u16> = HashMap::new();
    if let Ok(machines) = reg.machines.lock() {
        for (id, running) in machines.iter() {
            ports.insert(id.clone(), running.port);
        }
    }
    let panel = reg.panel.lock().map(|p| p.as_ref().map(|p| p.port)).unwrap_or(None);
    let mut map = serde_json::Map::new();
    for s in servers {
        if let Some(port) = ports.get(&s.id) {
            map.insert(s.id.clone(), json!(port));
        }
    }
    json!({
        "enabled": panel.is_some(),
        "panelUrl": panel.map(|p| format!("http://{LOOPBACK}:{p}/")),
        "ports": map,
    })
}

/// 后台把上游响应搬回来时用的超时；连接长期无数据就关掉，别把线程永远挂住。
pub const UPSTREAM_IO_TIMEOUT: Duration = Duration::from_secs(60);
