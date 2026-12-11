//! App 内 loopback-only HTTP debug 服务。
//!
//! 只绑定 127.0.0.1 的随机端口，token 每次启动随机生成。所有端点必须带
//! ?token= 或 Authorization: Bearer，无 token 一律 401。端口与 token 在启动时
//! 经 debug 事件推给 Kotlin，Kotlin 用 Log.d("DSH_DEBUG", ...) 打到 logcat。

use serde_json::{json, Value};
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// 绑定地址。禁止 0.0.0.0：debug 服务只能从本机访问。
pub(crate) const LOOPBACK_HOST: &str = "127.0.0.1";

/// /invoke 允许的业务命令。业务真源仍是 shell_api::shell_dispatch，这里只做白名单。
pub(crate) const BUSINESS_COMMANDS: &[&str] = &[
    "shell.sessions",
    "shell.newSession",
    "shell.openSession",
    "shell.archive",
    "shell.live",
    "shell.status",
    "shell.bootstrap",
    "shell.saveServer",
    "shell.setLanCapable",
];

/// 只读帧：不碰业务，靠 debug 事件让 Kotlin 回读本机 View 状态。
pub(crate) const READ_COMMANDS: &[&str] = &["debug.uiState"];

const DEFAULT_LOG_LINES: usize = 200;
const MAX_LOG_LINES: usize = 2000;
const MAX_REQUEST_BYTES: usize = 64 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(5);
/// 空闲多久自动关掉。脚本用完不关也不能长期留一个监听面。
const IDLE_TIMEOUT: Duration = Duration::from_secs(10 * 60);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DebugUiAction {
    OpenLeftDrawer,
    OpenRightDrawer,
    OpenSettings,
    OpenFloating,
    NewSession,
    StopSession,
    SendPrompt,
}

impl DebugUiAction {
    fn as_str(self) -> &'static str {
        match self {
            DebugUiAction::OpenLeftDrawer => "ui.openLeftDrawer",
            DebugUiAction::OpenRightDrawer => "ui.openRightDrawer",
            DebugUiAction::OpenSettings => "ui.openSettings",
            DebugUiAction::OpenFloating => "ui.openFloating",
            DebugUiAction::NewSession => "ui.newSession",
            DebugUiAction::StopSession => "ui.stopSession",
            DebugUiAction::SendPrompt => "ui.sendPrompt",
        }
    }
}

#[derive(Debug)]
pub(crate) enum DebugCommand {
    Business(String),
    Ui(DebugUiAction),
    Read(String),
}

pub(crate) fn map_ui_action(cmd: &str) -> Option<DebugUiAction> {
    match cmd {
        "ui.openLeftDrawer" => Some(DebugUiAction::OpenLeftDrawer),
        "ui.openRightDrawer" => Some(DebugUiAction::OpenRightDrawer),
        "ui.openSettings" => Some(DebugUiAction::OpenSettings),
        "ui.openFloating" => Some(DebugUiAction::OpenFloating),
        "ui.newSession" => Some(DebugUiAction::NewSession),
        "ui.stopSession" => Some(DebugUiAction::StopSession),
        "ui.sendPrompt" => Some(DebugUiAction::SendPrompt),
        _ => None,
    }
}

pub(crate) fn classify_command(cmd: &str) -> Option<DebugCommand> {
    if let Some(action) = map_ui_action(cmd) {
        return Some(DebugCommand::Ui(action));
    }
    if READ_COMMANDS.contains(&cmd) {
        return Some(DebugCommand::Read(cmd.to_string()));
    }
    if BUSINESS_COMMANDS.contains(&cmd) {
        return Some(DebugCommand::Business(cmd.to_string()));
    }
    None
}

pub(crate) fn ui_action_payload(action: &str) -> Value {
    json!({ "scope": "ui", "action": action })
}

pub(crate) fn ui_action_payload_with_params(action: &str, params: &Value) -> Value {
    let mut payload = json!({ "scope": "ui", "action": action });
    if let (Some(obj), Some(input)) = (payload.as_object_mut(), params.as_object()) {
        for (key, value) in input {
            obj.insert(key.clone(), value.clone());
        }
    }
    payload
}

pub(crate) fn read_request_payload(_cmd: &str, request_id: &str) -> Value {
    json!({ "scope": "read", "requestId": request_id })
}

pub(crate) fn request_id_from(params: &Value) -> String {
    if let Some(id) = params
        .get("requestId")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
    {
        return id.to_string();
    }
    if let Some(id) = params.get("requestId").and_then(Value::as_u64) {
        return id.to_string();
    }
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    format!("r{millis}-{}", COUNTER.fetch_add(1, Ordering::Relaxed))
}

fn hex_value(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode(raw: &str) -> String {
    if !raw.contains('%') {
        return raw.to_string();
    }
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(high), Some(low)) = (hex_value(bytes[i + 1]), hex_value(bytes[i + 2])) {
                out.push(high * 16 + low);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn query_param(target: &str, key: &str) -> Option<String> {
    let query = target.split_once('?')?.1;
    query.split('&').find_map(|pair| {
        let (name, value) = pair.split_once('=')?;
        if name == key {
            Some(percent_decode(value))
        } else {
            None
        }
    })
}

fn random_bytes(len: usize) -> Vec<u8> {
    if let Ok(mut file) = fs::File::open("/dev/urandom") {
        let mut buf = vec![0u8; len];
        if file.read_exact(&mut buf).is_ok() {
            return buf;
        }
    }
    // /dev/urandom 不可用时用时间加进程内计数混合，仍保证每次启动不同。
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let mut seed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos() as u64;
    seed ^= COUNTER
        .fetch_add(1, Ordering::Relaxed)
        .wrapping_mul(0x9E37_79B9_7F4A_7C15);
    (0..len)
        .map(|_| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            (seed >> 33) as u8
        })
        .collect()
}

fn new_token() -> String {
    random_bytes(24)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// 定长逐字节比较，不能提前返回：时序侧信道不能泄露 token 前缀。
fn token_equal(supplied: &str, expected: &str) -> bool {
    let a = supplied.as_bytes();
    let b = expected.as_bytes();
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for i in 0..a.len() {
        diff |= a[i] ^ b[i];
    }
    diff == 0
}

#[derive(Debug)]
struct ParsedRequest {
    method: String,
    target: String,
    headers: Vec<(String, String)>,
    body: String,
}

fn parse_request(raw: &str) -> Option<ParsedRequest> {
    let split = raw.find("\r\n\r\n")?;
    let (head, body) = raw.split_at(split + 4);
    let mut lines = head[..split].split("\r\n");
    let first = lines.next()?;
    let mut parts = first.split_whitespace();
    let method = parts.next()?.to_ascii_uppercase();
    let target = parts.next()?.to_string();
    let mut headers = Vec::new();
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            headers.push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
        }
    }
    Some(ParsedRequest {
        method,
        target,
        headers,
        body: body.to_string(),
    })
}

fn authorized(req: &ParsedRequest, token: &str) -> bool {
    let supplied = query_param(&req.target, "token").or_else(|| {
        req.headers
            .iter()
            .find(|(name, _)| name == "authorization")
            .and_then(|(_, value)| {
                if value.len() > 7 && value[..7].eq_ignore_ascii_case("Bearer ") {
                    Some(value[7..].trim().to_string())
                } else {
                    None
                }
            })
    });
    supplied.is_some_and(|value| token_equal(&value, token))
}

fn content_length(head: &str) -> usize {
    for line in head.lines().skip(1) {
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("content-length") {
                return value.trim().parse().unwrap_or(0);
            }
        }
    }
    0
}

fn find_separator(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn read_request(stream: &mut TcpStream) -> Option<String> {
    let _ = stream.set_read_timeout(Some(READ_TIMEOUT));
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
            Err(_) => break,
        }
        if let Some(pos) = find_separator(&buf, b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&buf[..pos]);
            let needed = pos + 4 + content_length(&head);
            if buf.len() >= needed {
                break;
            }
        }
        if buf.len() > MAX_REQUEST_BYTES {
            break;
        }
    }
    if buf.is_empty() {
        None
    } else {
        Some(String::from_utf8_lossy(&buf).into_owned())
    }
}

fn log_tail(log_dir: &Path, lines: usize) -> Value {
    let path = log_dir.join("pocket-log.txt");
    let content = fs::read_to_string(&path).unwrap_or_default();
    let all: Vec<&str> = content.lines().collect();
    let take = lines.min(MAX_LOG_LINES);
    let start = all.len().saturating_sub(take);
    let tail = &all[start..];
    json!({
        "ok": true,
        "path": path.to_string_lossy(),
        "count": tail.len(),
        "lines": tail,
    })
}

fn invoke(body: &str) -> (u16, String) {
    let value: Value = match serde_json::from_str(body) {
        Ok(value) => value,
        Err(_) => return (400, json!({ "error": "body must be a JSON object" }).to_string()),
    };
    let Some(cmd) = value.get("cmd").and_then(Value::as_str) else {
        return (400, json!({ "error": "cmd is required" }).to_string());
    };
    let params = value
        .get("params")
        .filter(|params| params.is_object())
        .cloned()
        .unwrap_or_else(|| json!({}));
    match classify_command(cmd) {
        Some(DebugCommand::Business(name)) => {
            // 业务只走统一入口，不在这里另写分发或直连 native_bridge。
            (200, crate::shell_api::shell_dispatch(&name, &params.to_string()))
        }
        Some(DebugCommand::Ui(action)) => {
            let name = action.as_str();
            crate::shell_api::shell_emit(
                crate::shell_config::event::KIND_DEBUG,
                &ui_action_payload_with_params(name, &params),
            );
            (200, json!({ "ok": true, "action": name }).to_string())
        }
        Some(DebugCommand::Read(cmd)) => {
            // 只读帧不碰业务：发 read 请求让 Kotlin 把本机 View 状态打回 logcat。
            let request_id = request_id_from(&params);
            crate::shell_api::shell_emit(
                crate::shell_config::event::KIND_DEBUG,
                &read_request_payload(&cmd, &request_id),
            );
            (
                200,
                json!({ "ok": true, "cmd": cmd, "requestId": request_id }).to_string(),
            )
        }
        None => (403, json!({ "error": format!("command not allowed: {cmd}") }).to_string()),
    }
}

pub(crate) fn handle_request(request: &str, token: &str, log_dir: &Path) -> (u16, String) {
    let Some(req) = parse_request(request) else {
        return (400, json!({ "error": "malformed request" }).to_string());
    };
    if !authorized(&req, token) {
        return (401, json!({ "error": "unauthorized" }).to_string());
    }
    let path = req.target.split('?').next().unwrap_or("").to_string();
    match (req.method.as_str(), path.as_str()) {
        ("GET", "/snapshot") => {
            let sessions = crate::shell_api::shell_dispatch("shell.sessions", "{}");
            let status = crate::shell_api::shell_dispatch("shell.status", "{}");
            (200, snapshot_summary(&sessions, &status).to_string())
        }
        ("GET", "/logs") => {
            let lines = query_param(&req.target, "lines")
                .and_then(|value| value.parse::<usize>().ok())
                .unwrap_or(DEFAULT_LOG_LINES);
            (200, log_tail(log_dir, lines).to_string())
        }
        ("POST", "/invoke") => invoke(&req.body),
        ("GET", "/close") => (200, json!({ "ok": true, "closed": true }).to_string()),
        (_, "/close") => (405, json!({ "error": "method not allowed" }).to_string()),
        _ => (404, json!({ "error": "not found" }).to_string()),
    }
}

/// 只读摘要，不重跑业务：两个入参都来自 shell_dispatch 的回包。
pub(crate) fn snapshot_summary(sessions_raw: &str, status_raw: &str) -> Value {
    let sessions: Value = serde_json::from_str(sessions_raw).unwrap_or(Value::Null);
    let status: Value = serde_json::from_str(status_raw).unwrap_or(Value::Null);
    let mut servers = Vec::new();
    let (mut total, mut running) = (0usize, 0usize);
    if let Some(list) = sessions.get("servers").and_then(Value::as_array) {
        for entry in list {
            let mut workspaces = 0usize;
            let mut count = 0usize;
            let mut active = 0usize;
            if let Some(rows) = entry.get("workspaces").and_then(Value::as_array) {
                workspaces = rows.len();
                for ws in rows {
                    if let Some(items) = ws.get("sessions").and_then(Value::as_array) {
                        for row in items {
                            count += 1;
                            if row.get("running").and_then(Value::as_bool).unwrap_or(false) {
                                active += 1;
                            }
                        }
                    }
                }
            }
            total += count;
            running += active;
            servers.push(json!({
                "id": entry.get("id").cloned().unwrap_or(Value::Null),
                "name": entry.get("name").cloned().unwrap_or(Value::Null),
                "online": entry.get("online").and_then(Value::as_bool).unwrap_or(false),
                "workspaces": workspaces,
                "sessions": count,
                "running": active,
            }));
        }
    }
    let mut status_servers = Vec::new();
    let mut online = 0usize;
    if let Some(list) = status.get("servers").and_then(Value::as_array) {
        for entry in list {
            let is_online = entry.get("online").and_then(Value::as_bool).unwrap_or(false);
            if is_online {
                online += 1;
            }
            status_servers.push(json!({
                "id": entry.get("id").cloned().unwrap_or(Value::Null),
                "name": entry.get("name").cloned().unwrap_or(Value::Null),
                "channel": entry.get("channel").cloned().unwrap_or(Value::Null),
                "online": is_online,
                "lanOk": entry.get("lanOk").and_then(Value::as_bool).unwrap_or(false),
                "wanOk": entry.get("wanOk").and_then(Value::as_bool).unwrap_or(false),
            }));
        }
    }
    json!({
        "snapshot": {
            "at": sessions.get("at").cloned().unwrap_or(Value::Null),
            "pending": sessions.get("pending").and_then(Value::as_bool).unwrap_or(false),
            "servers": servers,
            "totalSessions": total,
            "runningSessions": running,
        },
        "status": {
            "servers": status_servers,
            "online": online,
            "networkRev": status.get("networkRev").cloned().unwrap_or_else(|| json!(0)),
            "lineRelayPort": status.get("lineRelayPort").cloned().unwrap_or_else(|| json!(0)),
        },
    })
}

fn status_text(status: u16) -> &'static str {
    match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        _ => "Internal Server Error",
    }
}

fn http_response(status: u16, body: &str) -> String {
    format!(
        "HTTP/1.1 {status} {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{}",
        status_text(status),
        body.len(),
        body
    )
}

/// 只有带正确 token 的 /close 才停服务；判定与 handle_request 分开，便于复用。
fn should_close(request: &str, token: &str) -> bool {
    let Some(req) = parse_request(request) else {
        return false;
    };
    if !authorized(&req, token) {
        return false;
    }
    req.target.split('?').next().unwrap_or("") == "/close"
}

pub(crate) struct DebugServer {
    addr: SocketAddr,
    token: String,
    log_dir: PathBuf,
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl DebugServer {
    pub(crate) fn start(log_dir: PathBuf) -> std::io::Result<Self> {
        let listener = TcpListener::bind((LOOPBACK_HOST, 0))?;
        let addr = listener.local_addr()?;
        let token = new_token();
        let stop = Arc::new(AtomicBool::new(false));
        listener.set_nonblocking(true)?;
        let worker_token = token.clone();
        let worker_stop = stop.clone();
        let worker_dir = log_dir.clone();
        let thread = std::thread::Builder::new()
            .name("dsh-debug-http".to_string())
            .spawn(move || {
                let mut last_activity = Instant::now();
                while !worker_stop.load(Ordering::Relaxed) {
                    match listener.accept() {
                        Ok((mut stream, _)) => {
                            last_activity = Instant::now();
                            if let Some(raw) = read_request(&mut stream) {
                                let close = should_close(&raw, &worker_token);
                                let (status, body) = handle_request(&raw, &worker_token, &worker_dir);
                                let response = http_response(status, &body);
                                let _ = stream.write_all(response.as_bytes());
                                let _ = stream.flush();
                                if close {
                                    worker_stop.store(true, Ordering::Relaxed);
                                    break;
                                }
                            }
                        }
                        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                            if last_activity.elapsed() >= IDLE_TIMEOUT {
                                worker_stop.store(true, Ordering::Relaxed);
                                break;
                            }
                            std::thread::sleep(Duration::from_millis(50));
                        }
                        Err(_) => break,
                    }
                }
            })?;
        Ok(Self {
            addr,
            token,
            log_dir,
            stop,
            thread: Some(thread),
        })
    }

    pub(crate) fn bound_addr(&self) -> SocketAddr {
        self.addr
    }

    pub(crate) fn port(&self) -> u16 {
        self.addr.port()
    }

    pub(crate) fn token(&self) -> &str {
        &self.token
    }

    pub(crate) fn endpoint_payload(&self) -> Value {
        json!({
            "scope": "channel",
            "port": self.port(),
            "token": self.token,
        })
    }

    pub(crate) fn close(&self) {
        self.stop.store(true, Ordering::Relaxed);
    }

    pub(crate) fn is_closed(&self) -> bool {
        self.stop.load(Ordering::Relaxed)
    }
}

impl Drop for DebugServer {
    fn drop(&mut self) {
        self.close();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

static ACTIVE: OnceLock<DebugServer> = OnceLock::new();

/// setup 接线：启动服务并把端点经 debug 事件推给 Kotlin。
pub(crate) fn install(app_data_dir: PathBuf) {
    match DebugServer::start(app_data_dir) {
        Ok(server) => {
            let payload = server.endpoint_payload();
            if ACTIVE.set(server).is_ok() {
                crate::shell_api::shell_emit(crate::shell_config::event::KIND_DEBUG, &payload);
                // 原生桥在 Kotlin 首次调用前还没登记 JNI sink，那一帧会被静默丢掉。
                // 冷启动补几帧同一端点：脚本按 logcat 最后一条 scope=channel 取即可。
                let retry = payload;
                std::thread::spawn(move || {
                    for delay in [1000u64, 3000, 8000, 20000] {
                        std::thread::sleep(Duration::from_millis(delay));
                        if ACTIVE.get().is_some_and(|server| !server.is_closed()) {
                            crate::shell_api::shell_emit(
                                crate::shell_config::event::KIND_DEBUG,
                                &retry,
                            );
                        } else {
                            break;
                        }
                    }
                });
            }
        }
        Err(error) => {
            crate::native_log::log(format!("debug 通道启动失败：{error}"));
        }
    }
}
