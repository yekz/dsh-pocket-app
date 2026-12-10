//! 安卓原生壳的数据桥（Kotlin ↔ Rust）。
//!
//! 原生壳不再渲染本地页，顶栏、抽屉、设置全在 Kotlin 里画。它们要的数据
//! （地址簿、线路延迟、会话快照）都在这个文件里通过 JNI 同步取走。
//!
//! 两条铁律：
//!
//! 1. **只能在后台线程调**。`shell.sessions` 会真去连每台电脑（同步 HTTP），
//!    放主线程就是卡死。Kotlin 侧必须包一层线程池。
//! 2. **不许 panic**。发布档是 `panic = "abort"`，`catch_unwind` 在那种构建里
//!    拦不住，一次 panic 直接把 App 带走。所以这里全用 `Result` 与 `unwrap_or`，
//!    禁止下标、`unwrap`、`expect`。
//!
//! 方法名与返回结构见 `docs/方案/2026-11-15-安卓原生化壳.md` §3。

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::Instant;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::AppHandle;

use crate::Shared;

/// 壳的运行期上下文。`install` 在 `run()` 的 setup 里写一次，之后只读。
struct Ctx {
    app: AppHandle,
    shared: Shared,
}

static CTX: OnceLock<Ctx> = OnceLock::new();

/// 桥回包信封的独立快照。不能从 `shared` 读：tailcat 自动配对会持 shared 锁
/// 做最长 30 秒的网络 I/O，桥出口再拿同一把锁就会把所有回包卡住——
/// 真机症状是 status / openSession / live 全部不回包，nav 到不了、会话空白。
/// 这里只放 gen 与身份两个值，由 set_nav_target 主动推送，读侧无锁或极短锁。
static BRIDGE_GEN: AtomicU64 = AtomicU64::new(0);
static BRIDGE_IDENTITY: std::sync::RwLock<(String, String)> =
    std::sync::RwLock::new((String::new(), String::new()));

/// 导航权威变化时同步桥信封快照。调用方不得持有 shared 锁。
pub(crate) fn publish_bridge_identity(gen: u64, server_id: String, session_id: String) {
    if let Ok(mut guard) = BRIDGE_IDENTITY.write() {
        *guard = (server_id, session_id);
    }
    BRIDGE_GEN.store(gen, Ordering::Relaxed);
}

/// 由 `run()` 的 setup 调用一次。重复调用无副作用。
pub fn install(app: AppHandle, shared: Shared) {
    let _ = CTX.set(Ctx { app, shared });
    // 原生壳挂载早于 setup，冷启动时它发的 bootstrap/status 会拿到 `shell not installed`
    // 然后就此作废（抽屉空的、顶栏空着）。注册完主动通知一声，壳立刻重拉。
    push_event("ready", &serde_json::json!({}));
}

/// 地址簿的字段名：`shell.saveServer` 的 JSON、原生添加/编辑对话框、Rust 的 `Server` 三处同名。
///
/// 抽出来是为了能测——两端各自手写字符串时，漏一个字段的表现是「编辑后密码没了」
/// 或「改了名顶栏不变」，都不会报错。
pub const SERVER_FIELDS: [&str; 8] = [
    "id",
    "name",
    "lanUrl",
    "lanPin",
    "wanUrl",
    "wanPin",
    "tailcatUrl",
    "platform",
];

/// 抽屉的层级：机器 → 工作区 → 会话。原生 DrawerView 与方案文档共用这一份顺序。
pub const DRAWER_LEVELS: [&str; 3] = ["server", "workspace", "session"];

/// 桥方法。字符串到方法的映射单独抽出来，桌面上就能测，不用真机。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    /// 按等级读日志页内容。参数 `{"level":"info|warn|error"}`，返回 `{"text":"..."}`。
    /// 只返回对应等级文件，不含其它等级：用户点哪个等级就看哪一份。
    LogLevel,
    /// 前端上报一行日志。参数 `{"level":"info|warn|error","message":"..."}`。
    /// release WebView 吞 console，这是真机上唯一能拿到前端诊断的途径。
    LogWrite,
    /// 首屏：平台、版本、地址簿、设置。
    Bootstrap,
    /// 每台电脑的线路状态（顶栏那两行延迟）。
    Status,
    /// 会话快照（抽屉三级列表）。
    Sessions,
    /// 归档会话。参数 `{"serverId":"...","sessionId":"..."}`，回 `{"ok":true}` 或 `{"ok":false,"error":"..."}`。
    /// 原生模式没有 DSH 页面钩子，必须经插件端点写宿主注册表。
    Archive,
    /// 新增或改一台电脑。参数就是 `Server` 本体。
    SaveServer,
    /// 删一台电脑。参数 `{"id": "..."}`。
    DeleteServer,
    /// 切到某条会话。参数 `{"serverId": "...", "sessionId": "..."}`。
    OpenSession,
    /// 在某台机器的某工作区新建一条会话。参数 `{"serverId": "...", "workspaceId": "..."}`。
    /// 页面不在那台机器时先切过去，加载完再补建（跨机器「先切后建」）。
    NewSession,
    /// 交系统打开链接（更新包、文档）。参数 `{"url": "..."}`。
    OpenExternal,
    /// 原生代码查看器：按机器选线路拉文件内容。参数
    /// `{"serverId":"...","path":"/abs/file.ts","name":"file.ts"}`。
    /// 只走代理的文件端点，鉴权与工作区白名单由插件侧判定。
    FetchFile,
    /// 原生代码查看器的 diff：按机器选线路取 unified 文本。参数
    /// `{"serverId":"...","gitPath":"...","scope":"staged|unstaged","sessionId":"...","seq":"...","index":"..."}`。
    /// 两类坐标二选一：git 路径+scope，或会话改动 sessionId+seq+index。
    FetchDiff,
    /// 取一次更新清单，取不到回 `{"info": null}`。
    CheckUpdate,
    /// 当前会话的任务/子代理计数（底栏胶囊）。参数 `{"sessionId": "..."}`。
    /// 只读插件那条本地端点，不碰宿主。
    Live,
    /// 改「那台电脑插件」里的任务通知开关。参数 `{"id": "...", "on": true}`。
    NotifySet,
    /// 改逐类型通知开关。参数 `{"id": "...", "kind": "ask", "on": true}`。
    NotifySetKind,
    /// 手机现在有没有 Wi-Fi。参数 `{"capable": true}`。没有就别去试内网线，
    /// 每条内网线都要等满超时，抽屉会一直转圈。
    SetLanCapable,
    /// Kotlin 侧 TailcatBridge 上报隧道状态。参数即 TailcatState：
    /// `{"connected":true,"localPort":12345,"path":"direct","error":""}`。
    /// 只写内存，不探网；后台轮询据此把 Tailcat 当第三条线路探。
    TailcatStatus,
    /// 读或写视图模式。参数 `{"mode":"native"|"web"}`：带 mode 就是写，
    /// 不带就是读。返回值 `{"mode":"..."}` 是当前（写入后的）模式。
    ViewMode,
    /// 读或写界面语言。参数 `{"language":"zh|en|ja|ko|ru"}`：带 language 就是写，
    /// 不带就是读。返回值 `{"language":"..."}` 是当前（写入后的）语言。
    Language,
    /// Kotlin 侧上报本机稳定的 tailcat nodekey。参数 `{"nodekey":"nodekey:<64hex>"}`。
    /// 只写内存；后台探测据此向已连通的电脑注册白名单。
    TailcatIdentity,
    /// Kotlin 侧上报一次连接的分层打点快照。参数 `{"budget":30000,"events":"a@1ms → b@2ms"}`。
    /// 只写日志，供手机侧定位 connect-overall 卡在哪一层。
    TailcatTrace,
    /// Kotlin 侧上报本机中继的端口。参数 `{"port":41234}`，0 表示中继没起来。
    /// Rust 据此把页面地址换成回环口：页面停在这个口上，换网就不用重载。
    LineRelayPort,
    /// Kotlin 侧上报本机时区偏移，让日志时间与手机系统时间一致。
    /// 参数 `{"offsetMinutes":480}`（东八区），负值表示西半球。
    LogTz,
    /// Kotlin 侧上报常驻 WebView 的槽位分配：哪台机器占哪个回环端口。
    /// 参数 `{"slots":[{"id":"...","port":47821},...]}`。Rust 据此按机器拼页面地址。
    RelaySlots,
    /// 常驻 WebView 切到某台机器：设 active、算好回环入口与「点开会话」脚本，
    /// 但**不导航**（Kotlin 那边直接切已加载的 WebView）。
    /// 参数 `{"serverId":"...","sessionId":"...","workspaceId":"..."}`。
    /// 回 `{"url":"...","js":"..."}`，让 Kotlin loadUrl（首次）与 evaluateJavascript。
    ResidentTarget,
    /// 可编程验证钩子：回 NavTarget 权威与所有派生状态的结构化快照。
    /// adb 广播 com.yekz.dshpocket.NAVSTATE 触发同步读取并落盘，不靠截图。
    NavState,
    /// Kotlin 收到 nav 事件、把中继目标落地后回执。参数 `{"seq":N}`。
    NavAck,
    /// 原生模式启动时告诉 Rust 只登记导航权威、不加载网页。
    /// 参数 `{"suppress": true|false}`；首次切网页模式前必须置回 false。
    SuppressWebNav,
    /// 导航拿到 503：中转通了但电脑端没开公网访问。当场把这条线判死并回切，
    /// 不再等看门狗下一轮探测。参数 `{"machine":"...","line":"...","status":503}`。
    /// 只认当前机器与 503；成功时回 `{"ok":true,"switched":true|false}`。
    LineFailed,
    /// App 前后台：把 `polling_paused` 写给 Rust，收线 / 按新 gen 重连。
    /// 参数 `{"paused": true}`。安卓原生视图下页面 visibilitychange 不可靠，
    /// 由 MainActivity.onPause/onResume 经这里直接通知。
    SetPollingPaused,
}

pub fn route(method: &str) -> Option<Method> {
    match method {
        "shell.bootstrap" => Some(Method::Bootstrap),
        "shell.status" => Some(Method::Status),
        "shell.sessions" => Some(Method::Sessions),
        "shell.archive" => Some(Method::Archive),
        "shell.saveServer" => Some(Method::SaveServer),
        "shell.deleteServer" => Some(Method::DeleteServer),
        "shell.openSession" => Some(Method::OpenSession),
        "shell.newSession" => Some(Method::NewSession),
        "shell.openExternal" => Some(Method::OpenExternal),
        "shell.fetchFile" => Some(Method::FetchFile),
        "shell.fetchDiff" => Some(Method::FetchDiff),
        "shell.checkUpdate" => Some(Method::CheckUpdate),
        "shell.live" => Some(Method::Live),
        "shell.notifySet" => Some(Method::NotifySet),
        "shell.notifySetKind" => Some(Method::NotifySetKind),
        "shell.setLanCapable" => Some(Method::SetLanCapable),
        "shell.tailcatStatus" => Some(Method::TailcatStatus),
        "shell.viewMode" => Some(Method::ViewMode),
        "shell.language" => Some(Method::Language),
        "shell.tailcatIdentity" => Some(Method::TailcatIdentity),
        "shell.tailcatTrace" => Some(Method::TailcatTrace),
        "shell.lineRelayPort" => Some(Method::LineRelayPort),
        "shell.relaySlots" => Some(Method::RelaySlots),
        "shell.residentTarget" => Some(Method::ResidentTarget),
        "shell.logTz" => Some(Method::LogTz),
        "shell.navState" => Some(Method::NavState),
        "shell.navAck" => Some(Method::NavAck),
        "shell.lineFailed" => Some(Method::LineFailed),
        "shell.suppressWebNav" => Some(Method::SuppressWebNav),
        "shell.setPollingPaused" => Some(Method::SetPollingPaused),
        "shell.logLevel" => Some(Method::LogLevel),
        "shell.logWrite" => Some(Method::LogWrite),
        _ => None,
    }
}

fn to_value<T: Serialize>(value: &T) -> Value {
    serde_json::to_value(value).unwrap_or(Value::Null)
}

/// 写视图模式的结果落到桥的返回值上。写盘失败如实回到磁盘权威：
/// 不报新模式，Kotlin 也不按新模式导航，避免内存与磁盘状态分叉。
fn view_mode_after_write(written: Result<String, String>, app: &AppHandle) -> String {
    match written {
        Ok(mode) => mode,
        Err(e) => {
            crate::native_log::log(format!("[view-mode] 写盘失败，保持磁盘权威：{e}"));
            crate::load_settings(app).view_mode
        }
    }
}

/// 首屏载荷。`settings` 由调用方传值，避免这里再依赖设置结构的字段名。
pub fn bootstrap_payload(
    servers: &[crate::Server],
    version: &str,
    platform: &str,
    settings: &Value,
) -> Value {
    json!({
        "version": version,
        "platform": platform,
        "servers": to_value(&servers),
        "settings": settings,
    })
}

/// 顶栏用的线路状态。只带原生壳要用的字段，整份 `LineStatus` 留给桌面端。
pub fn status_payload(
    servers: &[crate::Server],
    statuses: &HashMap<String, crate::LineStatus>,
    active: Option<&(String, String)>,
    network_rev: u64,
) -> Value {
    let mut list: Vec<Value> = Vec::with_capacity(servers.len());
    for server in servers {
        let status = statuses.get(&server.id);
        list.push(json!({
            "id": server.id,
            "name": server.name,
            "online": status.map(|s| s.reachable).unwrap_or(false),
            "channel": status.map(|s| s.channel.clone()).unwrap_or_else(|| "offline".to_string()),
            "lanOk": status.map(|s| s.lan_ok).unwrap_or(false),
            "lanMs": status.map(|s| s.lan_ms).unwrap_or(0),
            "wanOk": status.map(|s| s.wan_ok).unwrap_or(false),
            "wanMs": status.map(|s| s.wan_ms).unwrap_or(0),
            "lanNote": status.map(|s| s.lan_note.clone()).unwrap_or_default(),
            "wanNote": status.map(|s| s.wan_note.clone()).unwrap_or_default(),
            // 诊断面板与心跳条要的三样：首选线路通没通、它的延迟、最近 60 次探测。
            // 漏一个字段界面上不会报错——条画不出来、面板写「不可用」，
            // 看起来像网络真断，实际只是桥没带。
            "reachable": status.map(|s| s.reachable).unwrap_or(false),
            "ms": status.map(|s| s.ms).unwrap_or(0),
            // 纯链路延时（TCP 握手）：抽屉的读数与面板顶部用它，完整请求耗时留在
            // lanMs / wanMs 里给诊断。量不到就是 null——0 ms 读起来像「快到不用时间」。
            "lanConnMs": status.and_then(|s| s.lan_conn_ms),
            "wanConnMs": status.and_then(|s| s.wan_conn_ms),
            // Tailcat 直连线路：诊断面板据此显示连通性与路径（直连/中转回退）。
            "tailcatOk": status.map(|s| s.tailcat_ok).unwrap_or(false),
            "tailcatMs": status.map(|s| s.tailcat_ms).unwrap_or(0),
            "tailcatNote": status.map(|s| s.tailcat_note.clone()).unwrap_or_default(),
            "tailcatConnMs": status.and_then(|s| s.tailcat_conn_ms),
            // 换网中：抽屉与顶栏据此写「切换中」，不再显示上一张网的旧读数。
            "switching": status.map(|s| s.switching).unwrap_or(false),
            // 插件集合版本：手机端比对上一次见到的值，换代了就清插件缓存。
            "pluginRev": status.map(|s| s.plugin_rev.clone()).unwrap_or_default(),
            "beat": status.map(|s| s.beat.clone()).unwrap_or_default(),
        }));
    }
    // 本机中继的转发目标：手机端页面永远停在回环口，换线只换这一块。
    // 没有中继（桌面端、中继起不来）时是 null，Kotlin 侧据此不做任何事。
    json!({
        "servers": list,
        "lineRelay": relay_target(servers, statuses, active),
        // 换网次数：原生侧据此主动断掉旧连接。地址不变时（中转→中转）看不出来，
        // 但那条 TCP 已经不可能活着了。
        "networkRev": network_rev,
        // 中继端口回给壳：冷启动时壳可能比桥先起，端口那一次提交会丢。
        // 壳每次读状态都拿它核对一遍，是 0 就补送——这条自愈比「排一次重试」可靠。
        "lineRelayPort": crate::relay_port(),
    })
}

/// 中继要转发到哪条线路的哪个上游。
///
/// 三条线在这里收口：内网直连、中转 TLS、Tailcat 走隧道。手机端只认这一份，
/// 换线就是换这一份——页面地址不变，所以不需要重载。
///
/// 密码跟着一起给：换线后旧 cookie 已作废，中继要在每个请求上补当前线路的 token。
/// 这份载荷只在 JNI 里走（原生壳自己用），不进网页。
pub fn relay_target(
    servers: &[crate::Server],
    statuses: &HashMap<String, crate::LineStatus>,
    active: Option<&(String, String)>,
) -> Value {
    let Some((id, channel)) = active else {
        return Value::Null;
    };
    let Some(server) = servers.iter().find(|s| &s.id == id) else {
        return Value::Null;
    };
    let Some(line) = crate::line::LineId::parse(channel) else {
        return Value::Null;
    };
    // Tailcat 的上游在探测状态里（隧道映射到本机的那个端口），内网与中转在地址簿里。
    let base = match line {
        crate::line::LineId::Lan => server.lan_url.trim().to_string(),
        crate::line::LineId::Relay => server.wan_url.trim().to_string(),
        crate::line::LineId::Tailcat => statuses
            .get(id)
            .map(|s| s.tailcat_base.trim().to_string())
            .unwrap_or_default(),
    };
    if base.is_empty() {
        return Value::Null;
    }
    let (host, port, tls, host_header) = match split_upstream(&base) {
        Some(v) => v,
        None => return Value::Null,
    };
    let token = match line {
        crate::line::LineId::Lan => server.lan_pin.trim().to_string(),
        _ => server.wan_pin.trim().to_string(),
    };
    json!({
        "line": line.as_str(),
        // tailcat 的 TCP 连接要经隧道拨，不是对 host:port 直连。
        "mode": if matches!(line, crate::line::LineId::Tailcat) { "tailcat" } else { "direct" },
        "host": host,
        "port": port,
        "tls": tls,
        "hostHeader": host_header,
        "token": token,
        // 插件缓存按机器分桶：同一台电脑三条线路的 Host 各不相同，只有 server.id 不变。
        "machine": server.id.as_str(),
        // tailcat 隧道按地址分桶；机器 id 只用于缓存。拨隧道要拿地址找对应那条。
        "tailcatUrl": server.tailcat_url.as_str(),
        "localPort": crate::relay_port(),
    })
}

/// 把线路地址拆成「连哪、Host 写什么」。
///
/// Host 必须写上游自己的名字：手机→上游这一段由中继发起，透传 127.0.0.1
/// 会被电脑侧当成回环来源而免登录，那正是待办里那条 P0。
fn split_upstream(base: &str) -> Option<(String, u16, bool, String)> {
    let url = tauri::Url::parse(base).ok()?;
    let host = url.host_str()?.to_string();
    let tls = url.scheme() == "https";
    let port = url.port_or_known_default()?;
    let default_port = if tls { 443 } else { 80 };
    let host_header = if port == default_port {
        host.clone()
    } else {
        format!("{host}:{port}")
    };
    Some((host, port, tls, host_header))
}

/// 内存里的地址簿条数。只给诊断用，不参与判断。
fn mem_server_count(ctx: &Ctx) -> usize {
    let st = ctx.shared.lock().unwrap_or_else(|e| e.into_inner());
    st.servers.len()
}

/// 桥调用要用的地址簿：内存为准，内存空了就从盘上兜一次并写回。
///
/// 安卓冷启动时 setup 里的 `load_servers` 可能读在数据目录就绪之前，读到空；
/// 之后除了用户增删机器再没人写 `st.servers`，于是状态与会话会一直是空的
/// （真机表现：设置页两台机器有延迟，抽屉却说「还没有添加电脑」）。
/// 有内存数据时仍以内存为准——刚保存完要立刻看到，不能等盘。
fn live_servers(ctx: &Ctx) -> Vec<crate::Server> {
    let mem = {
        let st = ctx.shared.lock().unwrap_or_else(|e| e.into_inner());
        st.servers.clone()
    };
    if !mem.is_empty() {
        return mem;
    }
    let disk = crate::load_servers(&ctx.app);
    if disk.is_empty() {
        // 兜底也没读到：把找过的路径和文件在不在写进日志，省得下次又从头猜「抽屉为什么是空的」。
        let said = match crate::store_path(&ctx.app) {
            Ok(p) => format!("{}（{}）", p.display(), if p.exists() {
                crate::generated::i18n::t("存在但没解析出机器", &[])
            } else {
                crate::generated::i18n::t("不存在", &[])
            }),
            Err(e) => crate::generated::i18n::t("路径不可用：{e}", &[("e", &e.to_string())]),
        };
        crate::native_log::log(format!("地址簿兜底：0 台，{said}"));
    }
    if !disk.is_empty() {
        let mut st = ctx.shared.lock().unwrap_or_else(|e| e.into_inner());
        if st.servers.is_empty() {
            st.servers = disk.clone();
        }
    }
    disk
}

/// 给桥回包套一层代次与身份信封。Kotlin 用它丢弃旧回包、拒绝跨会话写入。
/// CTX 还没装好（冷启动早帧）时原样返回，Kotlin 按 gen=0 走兼容路径。
pub(crate) fn wrap_bridge_envelope(out: String) -> String {
    wrap_envelope(out)
}

/// 桥信封快照的 gen。统一事件出口每条 payload 都要带它。
pub(crate) fn bridge_gen() -> u64 {
    BRIDGE_GEN.load(Ordering::Relaxed)
}

/// 桥信封快照的 identity。与 gen 一样取自独立原子快照，不拿 shared 锁。
pub(crate) fn bridge_identity() -> Value {
    let (server_id, session_id) = BRIDGE_IDENTITY
        .read()
        .map(|g| (g.0.clone(), g.1.clone()))
        .unwrap_or_default();
    json!({ "serverId": server_id, "sessionId": session_id })
}

/// 桌面 emit 要用已安装的 AppHandle。冷启动早帧还没装桥时返回 None，调用方跳过。
#[cfg(desktop)]
pub(crate) fn installed_app() -> Option<&'static AppHandle> {
    CTX.get().map(|ctx| &ctx.app)
}

fn wrap_envelope(out: String) -> String {
    // 只读独立原子快照，绝不拿 shared 锁——理由见 BRIDGE_GEN 的注释。
    let gen = BRIDGE_GEN.load(Ordering::Relaxed);
    let (server_id, session_id) = BRIDGE_IDENTITY
        .read()
        .map(|g| (g.0.clone(), g.1.clone()))
        .unwrap_or_default();
    let mut value = match serde_json::from_str::<Value>(&out) {
        Ok(v) => v,
        Err(_) => return out,
    };
    let Some(obj) = value.as_object_mut() else {
        return out;
    };
    obj.insert("gen".into(), json!(gen));
    obj.insert(
        "identity".into(),
        json!({ "serverId": server_id, "sessionId": session_id }),
    );
    value.to_string()
}

/// 同步分发。返回 JSON 字符串；任何失败都退化成 `{"error": "..."}`，
/// 让 Kotlin 侧能显示原因，而不是拿一个空串猜。
pub fn dispatch(method: &str, params: &str) -> String {
    crate::shell_api::shell_dispatch(method, params)
}

/// 取前 `max` 个字符，日志里不需要整份 JSON（会话快照能有几十 KB）。
pub(crate) fn clip_params(text: &str, max: usize) -> String {
    let mut out = String::new();
    for (i, ch) in text.chars().enumerate() {
        if i >= max {
            out.push('…');
            return out;
        }
        out.push(ch);
    }
    out
}

/// 前端日志落盘。不需要壳上下文：冷启动时原生壳比 `setup` 早，主线程这一条
/// 通道必须能写——否则真机上最该看的头几行日志一个字都留不下来。
fn log_write(params: &str) -> String {
    let level = crate::native_log::Level::parse(&field(params, "level"));
    let message = field(params, "message");
    if !message.is_empty() {
        crate::native_log::log_at(level, message);
    }
    json!({ "ok": true }).to_string()
}

pub(crate) fn dispatch_inner(method: &str, params: &str) -> String {
    let Some(kind) = route(method) else {
        return json!({ "error": format!("unknown method: {method}") }).to_string();
    };
    // 参数校验放在查上下文之前：参数据错是调用方的错，报错要指向调用方，
    // 不能因为「壳还没装好」就把「你没传 url」这种明确的错盖成一句 shell not installed。
    match kind {
        Method::DeleteServer if field(params, "id").is_empty() => {
            return json!({ "error": crate::generated::i18n::t("id 不能为空", &[]) }).to_string();
        }
        Method::OpenExternal if field(params, "url").is_empty() => {
            return json!({ "error": crate::generated::i18n::t("url 不能为空", &[]) }).to_string();
        }
        Method::FetchFile
            if field(params, "serverId").is_empty() || field(params, "path").is_empty() =>
        {
            return json!({ "error": crate::generated::i18n::t("serverId 与 path 都不能为空", &[]) }).to_string();
        }
        Method::FetchDiff if field(params, "serverId").is_empty() => {
            return json!({ "error": crate::generated::i18n::t("serverId 不能为空", &[]) }).to_string();
        }
        Method::NotifySet | Method::NotifySetKind if field(params, "id").is_empty() => {
            return json!({ "error": crate::generated::i18n::t("id 不能为空", &[]) }).to_string();
        }
        Method::OpenSession
            if field(params, "serverId").is_empty() || field(params, "sessionId").is_empty() =>
        {
            return json!({ "error": crate::generated::i18n::t("serverId 与 sessionId 都不能为空", &[]) }).to_string();
        }
        Method::NewSession
            if field(params, "serverId").is_empty() || field(params, "workspaceId").is_empty() =>
        {
            return json!({ "error": crate::generated::i18n::t("serverId 与 workspaceId 都不能为空", &[]) }).to_string();
        }
        _ => {}
    }
    // 日志先处理：它不读壳上下文，而原生壳挂载早于 setup，冷启动那几条日志
    // 正好发生在 CTX 还没装好之前。放到下面对 CTX 的要求里就会被吞掉。
    if matches!(kind, Method::LogWrite) {
        return log_write(params);
    }
    let Some(ctx) = CTX.get() else {
        return json!({ "error": "shell not installed" }).to_string();
    };
    match kind {
        Method::Bootstrap => {
            // 走 live_servers：内存里有就立刻回，内存空（安卓冷启动读在数据目录就绪前）
            // 才回落到盘，和 status / sessions 同一条兜底，抽屉才不会和设置页各说各话。
            let servers = live_servers(ctx);
            let version = crate::app_version(ctx.app.clone());
            let settings = to_value(&crate::load_settings(&ctx.app));
            bootstrap_payload(&servers, &version, &crate::app_platform(), &settings).to_string()
        }
        Method::Status => {
            // 只回缓存，不许在这里探网：原生那次调用是同步的，探一台就要几百毫秒，
            // 两台加起来界面就停在「探测中」。真要新的就让后台去探，探完会推事件。
            let mem = mem_server_count(ctx);
            let servers = live_servers(ctx);
            let (statuses, active, network_rev) = {
                let st = ctx.shared.lock().unwrap_or_else(|e| e.into_inner());
                (st.status.clone(), st.active.clone(), st.net_rev)
            };
            let mut payload = status_payload(&servers, &statuses, active.as_ref(), network_rev);
            // 真机排查用：内存里的地址簿和盘上的可能不一致，带上两个数字就不用再猜。
            if let Some(obj) = payload.as_object_mut() {
                obj.insert("mem".to_string(), json!(mem));
                obj.insert("count".to_string(), json!(servers.len()));
            }
            spawn_throttled(&STATUS_PROBE_AT, 1200, {
                let app = ctx.app.clone();
                let shared = ctx.shared.clone();
                move || crate::probe_every_server(&app, &shared)
            });
            payload.to_string()
        }
        Method::LineRelayPort => {
            let port = field_u64(params, "port") as u16;
            crate::set_relay_port(port);
            // 端口一到就推一次状态：手机端要拿它拼页面地址，等下一轮探测太慢。
            push_status(&ctx.shared);
            json!({ "port": crate::relay_port() }).to_string()
        }
        Method::LogTz => {
            let minutes = field_i64(params, "offsetMinutes") as i32;
            crate::native_log::set_tz_offset_minutes(minutes);
            json!({ "offsetMinutes": minutes }).to_string()
        }
        Method::ResidentTarget => {
            // 常驻 WebView 切机器时不导航：Rust 算出这台机器该用的回环地址与
            // 「点开会话」脚本，Kotlin 直接把已加载的 WebView 提到前台并执行 JS。
            let server_id = field(params, "serverId");
            let session_id = field(params, "sessionId");
            let workspace = field(params, "workspaceId");
            // 首次登记：Kotlin 先选好槽位再问地址，把端口一起带过来。Rust 的槽位表
            // 是在 WebView 建好后才由 shell.relaySlots 异步通知的，晚于这里——
            // 不显式带上就会算成 A 的地址，B 槽页面加载在没起中继的口上白屏。
            let port_hint = field(params, "port").parse::<u16>().unwrap_or(0);
            if port_hint > 0 {
                crate::remember_relay_port(&server_id, port_hint);
            }
            let computed = crate::resident_target(&ctx.shared, &server_id, &session_id, &workspace);
            // resident_target 改了 active：立刻推一帧状态，让 Kotlin 按新 active 把
            // 转发目标落到对应槽位的中继实例。等下一次周期推送的话，B 槽页面首个
            // 请求可能吃 503（target 还停在旧机器）。
            push_status(&ctx.shared);
            json!({ "url": computed.0, "js": computed.1 }).to_string()
        }
        Method::RelaySlots => {
            let mut slots: Vec<(String, u16)> = Vec::new();
            if let Some(arr) = serde_json::from_str::<Value>(params)
                .ok()
                .and_then(|v| v.get("slots").and_then(|s| s.as_array()).cloned())
            {
                for item in arr {
                    let id = item.get("id").and_then(|x| x.as_str()).unwrap_or_default();
                    let port = item.get("port").and_then(|x| x.as_u64()).unwrap_or(0) as u16;
                    if !id.is_empty() && port > 0 {
                        slots.push((id.to_string(), port));
                    }
                }
            }
            crate::set_relay_slots(slots.clone());
            push_status(&ctx.shared);
            json!({ "slots": slots.iter().map(|(id, p)| json!({ "id": id, "port": p })).collect::<Vec<_>>() }).to_string()
        }
        Method::NavState => crate::nav_state_payload(&ctx.shared, &crate::load_settings(&ctx.app).view_mode).to_string(),
        Method::NavAck => {
            let seq = field_u64(params, "seq");
            crate::note_nav_ack(&ctx.shared, seq);
            json!({ "seq": seq, "acked": true }).to_string()
        }
        Method::SuppressWebNav => {
            let suppress = serde_json::from_str::<Value>(params)
                .ok()
                .and_then(|v| v.get("suppress")?.as_bool())
                .unwrap_or(false);
            crate::set_suppress_web_nav(suppress);
            json!({ "ok": true, "suppress": suppress }).to_string()
        }
        Method::LineFailed => {
            let machine = field(params, "machine");
            let line = field(params, "line");
            let status_code = field_u64(params, "status");
            let switched = crate::note_nav_failure(&ctx.app, &ctx.shared, &machine, &line, status_code);
            json!({ "ok": true, "switched": switched }).to_string()
        }
        Method::LogLevel => {
            let level = field(params, "level");
            json!({ "text": crate::native_log::dump_level(&level) }).to_string()
        }
        Method::LogWrite => log_write(params),
        Method::Sessions => {
            // 同上：`collect_sessions` 会逐台机器发 HTTP。放进 JNI 里同步跑，
            // 抽屉就永远停着「正在读取会话…」。回上一份快照，后台重算完再推。
            // 地址簿自愈要在取快照之前：内存空的时候重算出来的也还是空。
            live_servers(ctx);
            let (cached, server_count) = {
                let st = ctx.shared.lock().unwrap_or_else(|e| e.into_inner());
                (st.sessions_snapshot.clone(), st.servers.len())
            };
            let job = {
                let app = ctx.app.clone();
                let shared = ctx.shared.clone();
                move || crate::recompute_sessions(&app, &shared)
            };
            // 冷启动时缓存是空快照。若这一轮被 800ms 节流吞掉，就要等 30 秒兜底
            // 轮询才出会话——真机上表现为「打开后卡一分钟」。这里只抢一次强制名额。
            let cold_empty = cached.get("servers")
                .and_then(|v| v.as_array())
                .map_or(true, |a| a.is_empty());
            if claim_cold_sessions(cold_empty, server_count, &SESSIONS_COLD_DONE) {
                std::thread::spawn(job);
            } else {
                spawn_throttled(&SESSIONS_AT, 800, job);
            }
            cached.to_string()
        }
        Method::Archive => {
            let server_id = field(params, "serverId");
            let session_id = field(params, "sessionId");
            match crate::archive_session_on_server(&ctx.shared, &server_id, &session_id) {
                // 写成功后立刻重算并推 sessions：抽屉里的行下一帧就消失，不等 SSE 与 30s 兜底。
                Ok(()) => {
                    recompute_sessions_now(ctx);
                    json!({ "ok": true }).to_string()
                }
                Err(error) => json!({ "ok": false, "error": error }).to_string(),
            }
        }
        Method::SaveServer => {
            let parsed: Result<crate::Server, _> = serde_json::from_str(params);
            match parsed {
                // 密码框留空表示「不改这一项」：编辑已有机器时解析侧拿不到旧密码，
                // 直接写空串会把用户之前填的密码清掉。
                Ok(mut server) => {
                    // 密码框留空＝不改这一项：编辑时前端拿不到旧密码（也不该拿到明文回填），
                    // 直接写空串会把用户之前填的密码清掉。
                    if server.id.trim().is_empty() {
                        // 新增：没有 id 说明是新机器，空密码就是真的没有密码。
                    } else {
                        let old = {
                            let st = ctx.shared.lock().unwrap_or_else(|e| e.into_inner());
                            st.servers.iter().find(|s| s.id == server.id).cloned()
                        };
                        if let Some(old) = old {
                            if server.lan_pin.is_empty() {
                                server.lan_pin = old.lan_pin;
                            }
                            if server.wan_pin.is_empty() {
                                server.wan_pin = old.wan_pin;
                            }
                            if server.platform.is_empty() {
                                server.platform = old.platform;
                            }
                            if server.tailcat_url.is_empty() {
                                server.tailcat_url = old.tailcat_url;
                            }
                        }
                    }
                    match crate::save_server_inner(&ctx.app, &ctx.shared, server) {
                        Ok(servers) => to_value(&servers).to_string(),
                        Err(e) => json!({ "error": e }).to_string(),
                    }
                }
                Err(e) => json!({ "error": crate::generated::i18n::t("参数不是合法的一台电脑：{e}", &[("e", &e.to_string())]) }).to_string(),
            }
        }
        Method::DeleteServer => {
            let id = field(params, "id");
            if id.is_empty() {
                return json!({ "error": crate::generated::i18n::t("id 不能为空", &[]) }).to_string();
            }
            match crate::delete_server_inner(&ctx.app, &ctx.shared, &id) {
                Ok(servers) => to_value(&servers).to_string(),
                Err(e) => json!({ "error": e }).to_string(),
            }
        }
        Method::OpenSession => {
            let server_id = field(params, "serverId");
            let session_id = field(params, "sessionId");
            // 这条会话属于哪个工作区：换电脑后页面重新载入，工作区还没接上，
            // 直接 openSession 会被 DSH 判成未知会话，留下的就是空会话。
            let workspace_id = field(params, "workspaceId");
            match crate::open_session_inner(&ctx.app, &ctx.shared, &server_id, &session_id, &workspace_id) {
                Ok(()) => json!({ "ok": true }).to_string(),
                Err(e) => json!({ "error": e }).to_string(),
            }
        }
        Method::NewSession => {
            let server_id = field(params, "serverId");
            let workspace_id = field(params, "workspaceId");
            let agent_preset = field(params, "agentPreset");
            match crate::new_session_inner(&ctx.app, &ctx.shared, &server_id, &workspace_id, Some(&agent_preset)) {
                // 原生模式回的是宿主建出的新会话 id；壳据此收抽屉并进入那条会话。
                // 网页模式回空串，行为不变。
                Ok((sid, title)) => {
                    // 原生模式新建成功后宿主注册表已有新行，立刻重算推给抽屉；
                    // 网页模式回空 sid，这里也重算一次，代价很小且覆盖页面侧的新建。
                    recompute_sessions_now(ctx);
                    json!({ "ok": true, "sessionId": sid, "workspaceTitle": title }).to_string()
                }
                Err(e) => json!({ "error": e }).to_string(),
            }
        }
        Method::OpenExternal => {
            let url = field(params, "url");
            if url.is_empty() {
                return json!({ "error": crate::generated::i18n::t("url 不能为空", &[]) }).to_string();
            }
            // 调内部实现，不调 crate::open_external：那条命令体会转回 shell_dispatch，
            // 与这里构成无限递归（真机表现为点链接闪退）。
            match crate::open_external_inner(&ctx.app, &url) {
                Ok(()) => json!({ "ok": true }).to_string(),
                Err(e) => json!({ "error": e }).to_string(),
            }
        }
        Method::FetchFile => {
            let server_id = field(params, "serverId");
            let path = field(params, "path");
            let name = field(params, "name");
            match crate::fetch_file_on_server(&ctx.shared, &server_id, &path, &name) {
                Ok(content) => json!({ "ok": true, "content": content }).to_string(),
                Err(e) => json!({ "ok": false, "error": e }).to_string(),
            }
        }
        Method::FetchDiff => {
            let server_id = field(params, "serverId");
            let git_path = field(params, "gitPath");
            let scope = field(params, "scope");
            let session_id = field(params, "sessionId");
            let seq = field(params, "seq");
            let index = field(params, "index");
            match crate::fetch_diff_on_server(&ctx.shared, &server_id, &git_path, &scope, &session_id, &seq, &index) {
                Ok(diff) => json!({ "ok": true, "diff": diff }).to_string(),
                Err(e) => json!({ "ok": false, "error": e }).to_string(),
            }
        }
        Method::Live => {
            // 底栏那颗计数：只读插件端点，连不上就回 error 让 Kotlin 静默跳过，
            // 别把「读不到」画成「0 个任务」——那是在撒谎。
            let session_id = field(params, "sessionId");
            match crate::fetch_live_counts(&ctx.shared, &session_id) {
                Some(doc) => doc.to_string(),
                None => json!({ "error": crate::generated::i18n::t("读取任务计数失败", &[]) }).to_string(),
            }
        }        Method::CheckUpdate => match crate::fetch_update_info_result() {
            Ok(info) => json!({ "ok": true, "info": info }).to_string(),
            Err(reason) => json!({ "ok": false, "error": reason }).to_string(),
        },
        Method::NotifySet => {
            let id = field(params, "id");
            let on = serde_json::from_str::<Value>(params)
                .ok()
                .and_then(|v| v.get("on").and_then(|x| x.as_bool()))
                .unwrap_or(false);
            match crate::notify_set_inner(&ctx.app, &ctx.shared, &id, on) {
                Ok(enabled) => json!({ "notify": enabled }).to_string(),
                Err(e) => json!({ "error": e }).to_string(),
            }
        }
        Method::NotifySetKind => {
            let id = field(params, "id");
            let kind = field(params, "kind");
            let on = serde_json::from_str::<Value>(params)
                .ok()
                .and_then(|v| v.get("on").and_then(|x| x.as_bool()))
                .unwrap_or(false);
            match crate::notify_set_kind_inner(&ctx.app, &ctx.shared, &id, &kind, on) {
                Ok(enabled) => json!({ "on": enabled }).to_string(),
                Err(e) => json!({ "error": e }).to_string(),
            }
        }
        Method::SetLanCapable => {
            // 手机切到蜂窝后还去试每条内网线的话，每台机器都要等满超时，
            // 抽屉里就是「正在读取会话…」一直不结束。这里把网络类型告诉后端。
            let capable = serde_json::from_str::<Value>(params)
                .ok()
                .and_then(|v| v.get("capable").and_then(|x| x.as_bool()))
                .unwrap_or(true);
            let changed = {
                let mut st = ctx.shared.lock().unwrap_or_else(|e| e.into_inner());
                let changed = st.lan_capable != capable;
                st.lan_capable = capable;
                if changed {
                    st.lan_capable_at = Some(std::time::Instant::now());
                    st.lan_fail_streak = 0;
                    // 手机切网只走这条 JNI 通道，不走网页的 online/offline 事件。
                    // 以前这里只改一个布尔值：退避不动、net_rev 不动，于是关掉
                    // Wi-Fi 后要等下一轮（最长 320 秒）才重探，就是「半天没反应」。
                    // 现在按真实换网处理：清退避、作废旧读数、立刻补探。
                    st.net_rev = st.net_rev.wrapping_add(1);
                    // 换网：候选线路作废；冷却与频率窗口保留（已花掉的切换预算）。
                    for policy in st.switch_state.values_mut() {
                        policy.on_network_changed();
                    }
                    st.net_changed_pending = true;
                    for ls in st.status.values_mut() {
                        ls.switching = true;
                    }
                    for mem in st.probe_mem.values_mut() {
                        mem.ok = true;
                        mem.fail_streak = 0;
                    }
                    // lan/wan 换了：订阅连接池按新线路重连、聚合线程立刻跑一轮。
                    st.sessions_bus.bump_gen();
                    // 切网也立刻重算产物与积分：否则它们只能等 30/60 秒兜底。
                    st.artifacts_bus.bump_gen();
                    st.credits_bus.bump_gen();
                }
                changed
            };
            if changed {
                // 先把「切换中」推出去，别让界面挂着上一张网的读数等探测结果。
                crate::emit_status_if_changed(&ctx.app, &ctx.shared);
                // 再立刻补一轮探测。轮询线程自己也会在 1 秒内看到 net_rev 变化，
                // 但它可能正卡在上一轮的网络 I/O 里；直接踢一脚最坏只多探一次。
                spawn_throttled(&STATUS_PROBE_AT, 1200, {
                    let app = ctx.app.clone();
                    let shared = ctx.shared.clone();
                    move || crate::probe_every_server(&app, &shared)
                });
            }
            json!({ "capable": capable }).to_string()
        }
        Method::SetPollingPaused => {
            let paused = serde_json::from_str::<Value>(params)
                .ok()
                .and_then(|v| v.get("paused").and_then(|x| x.as_bool()))
                .unwrap_or(false);
            {
                let mut st = ctx.shared.lock().unwrap_or_else(|e| e.into_inner());
                crate::apply_polling_paused(&mut st, paused);
            }
            json!({ "paused": paused }).to_string()
        }
        Method::TailcatStatus => {
            // Kotlin 每台电脑各报一条隧道状态（带 address）。内存里按地址合并，
            // 立刻触发一次后台重探，让面板和选线尽快看到对应电脑的这条线。
            let parsed: Vec<crate::line::TailcatState> = serde_json::from_str(params)
                .or_else(|_| serde_json::from_str(params).map(|one| vec![one]))
                .unwrap_or_default();
            {
                let mut st = ctx.shared.lock().unwrap_or_else(|e| e.into_inner());
                crate::merge_tailcat_states(&mut st.tailcat_states, parsed.clone());
            }
            spawn_throttled(&STATUS_PROBE_AT, 1200, {
                let app = ctx.app.clone();
                let shared = ctx.shared.clone();
                move || crate::probe_every_server(&app, &shared)
            });
            to_value(&parsed).to_string()
        }
        Method::ViewMode => {
            // 带 mode 就是写，不带就是读。写入走 set_view_mode 同一份归一逻辑，
            // 读回来的是归一后的当前值——Kotlin 按钮显示的就是它。
            let requested = field(params, "mode");
            let mode = if requested.is_empty() {
                crate::load_settings(&ctx.app).view_mode
            } else {
                view_mode_after_write(crate::set_view_mode_inner(&ctx.app, &requested), &ctx.app)
            };
            // 落地链接由 Rust 算（app_link / app_chat_link 是唯一拼 URL 的地方），
            // Kotlin 只管导航。切原生落聊天屏，并带上从远程页 eval 来的机器/会话定位，
            // 本地页据此直接开原生聊天页，不再开空态。切网页的链接只作兜底：
            // Kotlin 走 openResident 回当前电脑的回环页，没有机器或会话时才用它。
            let server_id = field(params, "serverId");
            let session_id = field(params, "sessionId");
            let url = if mode == "native" {
                crate::app_chat_link(&server_id, &session_id)
            } else {
                crate::app_link("", "session")
            };
            // 落地页类别过统一分类原语显式下发，订阅者（Kotlin 三栏 / 本地页）据此
            // 区分「原生本地页 vs 远程整页」，不再从 url 的 scheme 猜——http 两个都是。
            let page_kind = crate::view_state::page_kind_label(
                Some(url.as_str()),
                crate::view_state::LOCAL_APP_HOST,
            );
            json!({ "mode": mode, "url": url, "pageKind": page_kind }).to_string()
        }
        Method::Language => {
            // 写盘与广播走 set_language_inner 同一份实现，读回的是归一后的当前值。
            let requested = field(params, "language");
            let language = if requested.is_empty() {
                crate::load_settings(&ctx.app).language
            } else {
                match crate::set_language_inner(&ctx.app, &requested) {
                    Ok(lang) => lang,
                    Err(e) => return json!({ "error": e }).to_string(),
                }
            };
            json!({ "language": language }).to_string()
        }
        Method::TailcatIdentity => {
            // 本机 nodekey 由 Kotlin 持久化后上报。只写内存，不探网，避免每次
            // bootstrap 刷新都发一遍注册；探测循环会据此自动 enroll。
            let key = field(params, "nodekey");
            if !key.starts_with("nodekey:") {
                crate::native_log::log(format!(
                    "[tailcat] 上报的 nodekey 非法: {}",
                    key.chars().take(40).collect::<String>()
                ));
                return json!({ "ok": false }).to_string();
            }
            {
                let mut st = ctx.shared.lock().unwrap_or_else(|e| e.into_inner());
                st.tailcat_nodekey = key.clone();
            }
            let preview: String = key.chars().take(20).collect();
            crate::native_log::log(format!("[tailcat] 收到手机 nodekey: {preview}…"));
            spawn_throttled(&STATUS_PROBE_AT, 1200, {
                let app = ctx.app.clone();
                let shared = ctx.shared.clone();
                move || crate::probe_every_server(&app, &shared)
            });
            json!({ "ok": true, "nodekey": key }).to_string()
        }
        Method::TailcatTrace => {
            // 分层打点快照。Kotlin 侧没有直写日志的通道，只能经桥转进来。
            // 有这一行才能判断 30 秒预算耗在哪一层：DERP 就绪、WG 握手、还是直连探测。
            let events = field(params, "events");
            let budget = field(params, "budget");
            crate::native_log::log(format!(
                "[tailcat-trace] 预算 {budget}ms | {}",
                if events.is_empty() { "无打点" } else { &events }
            ));
            json!({ "ok": true }).to_string()
        }
    }
}

/// 冷启动强制重算的名额只看「缓存空 + 地址簿已就位」。
/// 地址簿没加载时抢名额会让唯一一次强制机会浪费在 0 台机器上，之后只能等 30 秒兜底。
pub(crate) fn claim_cold_sessions(cached_empty: bool, server_count: usize, done: &AtomicBool) -> bool {
    if !cached_empty || server_count == 0 {
        return false;
    }
    !done.load(Ordering::Relaxed)
        && done
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Relaxed)
            .is_ok()
}

/// 上一次后台刷新是什么时候（毫秒时间戳）。连点刷新不该把每台机器探三遍。
static STATUS_PROBE_AT: AtomicU64 = AtomicU64::new(0);
static SESSIONS_AT: AtomicU64 = AtomicU64::new(0);
/// 冷启动那一轮只强制重算一次。之后回到 800ms 节流，避免冷启动的三条 bootstrap
/// 重试链把同一批机器连打三遍。
static SESSIONS_COLD_DONE: AtomicBool = AtomicBool::new(false);

/// 节流时钟的锚点。SystemTime 会被 NTP 或用户往回拨：回拨后 `now - last` 恒为 0，
/// 所有后台探测 / 会话重算都会被节流窗口挡掉。Instant 从进程启动起算，只增不减。
static THROTTLE_ANCHOR: OnceLock<Instant> = OnceLock::new();

/// 节流用的单调毫秒数。锚点只在首次调用时取，之后一直是相对值。
fn throttle_millis() -> u64 {
    THROTTLE_ANCHOR
        .get_or_init(Instant::now)
        .elapsed()
        .as_millis() as u64
}

/// 原子认领一个节流窗口：距上次不足 `every_ms` 返回 false；否则把 slot 更新为
/// `now` 并返回 true。`compare_exchange_weak` 保证并发调用只有一个赢家，
/// 避免 load→store 之间被抢占导致同轮起多份探测。
fn try_claim(slot: &AtomicU64, now: u64, every_ms: u64) -> bool {
    let mut last = slot.load(Ordering::Relaxed);
    loop {
        // now < last 只可能是旧时钟留下的未来值或锚点重置；当作窗口过期认领一次，
        // 不能让一次时钟回跳永久卡死后台任务。
        if now >= last && now - last < every_ms {
            return false;
        }
        match slot.compare_exchange_weak(last, now, Ordering::AcqRel, Ordering::Relaxed) {
            Ok(_) => return true,
            Err(observed) => last = observed,
        }
    }
}

/// 距上次不足 `every_ms` 就跳过，否则在后台线程跑一次。
pub(crate) fn spawn_throttled(slot: &AtomicU64, every_ms: u64, job: impl FnOnce() + Send + 'static) {
    let now = throttle_millis();
    if !try_claim(slot, now, every_ms) {
        return;
    }
    std::thread::spawn(job);
}

/// 归档 / 新建会话这类用户动作写成功后的即时重算。
///
/// 与 `shell.sessions` 的 800ms 节流不同：用户刚归档一行、刚建一行，下一帧就该看到结果。
/// 走 SSE 信号或 30 秒兜底都太慢，节流窗口还会把紧随其后的 `requestSync("sessions")` 吞掉。
/// 这里直接抢一个强制名额：无节流、后台线程跑，不阻塞 JNI 回包。
fn recompute_sessions_now(ctx: &Ctx) {
    let app = ctx.app.clone();
    let shared = ctx.shared.clone();
    std::thread::spawn(move || crate::recompute_sessions(&app, &shared));
}

/// 从参数 JSON 里取一个字符串字段，取不到回空串（不 panic、不 unwrap）。
fn field(params: &str, key: &str) -> String {
    serde_json::from_str::<Value>(params)
        .ok()
        .and_then(|v| v.get(key).and_then(|x| x.as_str()).map(str::to_string))
        .unwrap_or_default()
}

/// 数字字段。JSON 里 `{"port":47821}` 是数字，`{"port":"47821"}` 是字符串，
/// 两种都要认：Kotlin 用 JSONObject 传的是数字，早先只读字符串会把端口读成 0，
/// 中继口一直登记不上，页面就退化成直连真实地址（缓存与换网不重载全失效）。
fn field_u64(params: &str, key: &str) -> u64 {
    let Ok(v) = serde_json::from_str::<Value>(params) else {
        return 0;
    };
    let Some(node) = v.get(key) else { return 0 };
    node.as_u64()
        .or_else(|| node.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
        .unwrap_or(0)
}

fn field_i64(params: &str, key: &str) -> i64 {
    let Ok(v) = serde_json::from_str::<Value>(params) else {
        return 0;
    };
    let Some(node) = v.get(key) else { return 0 };
    node.as_i64()
        .or_else(|| node.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
        .unwrap_or(0)
}

/// 推一次线路状态给原生顶栏。形状与 `shell.status` 完全一致，原生侧同一个解析器。
pub fn push_status(shared: &Shared) {
    let (servers, statuses, active, network_rev) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        (st.servers.clone(), st.status.clone(), st.active.clone(), st.net_rev)
    };
    push_event("status", &status_payload(&servers, &statuses, active.as_ref(), network_rev));
}

/// 把事件推回 Kotlin（`NativeShellSink.onEvent`）。
///
/// 桌面端没有这个 sink，调用即空转——所以 `lib.rs` 里推送点可以无条件调。
pub fn push_event(kind: &str, payload: &Value) {
    crate::shell_api::shell_emit(kind, payload);
}

/// Android 传输适配器：把统一出口加过信封的事件交给 JNI sink。
/// 桌面与非 Android 构建空转。
pub(crate) fn push_android_sink(kind: &str, payload: &Value) {
    #[cfg(target_os = "android")]
    {
        android_sink::push(kind, payload);
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (kind, payload);
    }
}

#[cfg(target_os = "android")]
mod android_sink {
    use std::sync::OnceLock;

    use jni::objects::{GlobalRef, JClass, JObject, JString, JValue};
    use jni::sys::jstring;
    use jni::{JNIEnv, JavaVM};
    use serde_json::Value;

    static VM: OnceLock<JavaVM> = OnceLock::new();

    /// 缓存下来的 sink 类。Rust 线程是原生线程，直接 `find_class` 走的是系统类加载器，
    /// 找不到 app 的类（静默失败、事件全丢）；所以趁 JNI 调用进来的那一刻（调用方是 Java 线程）
    /// 先取一次全局引用存着。真机现象：Rust 推的 status/sessions 事件根本到不了壳。
    static SINK_CLASS: OnceLock<GlobalRef> = OnceLock::new();

    const SINK: &str = "com/yekz/dshpocket/native/NativeShellSink";

    fn cache_sink(env: &mut JNIEnv) {
        if SINK_CLASS.get().is_some() {
            return;
        }
        if let Ok(class) = env.find_class(SINK) {
            if let Ok(global) = env.new_global_ref(class) {
                let _ = SINK_CLASS.set(global);
            }
        }
    }

    fn read(env: &mut JNIEnv, s: &JString) -> String {
        env.get_string(s).map(String::from).unwrap_or_default()
    }

    /// `NativeShellBridge.call(method, params)` 的 JNI 入口。
    ///
    /// 安全说明：Kotlin 侧保证两个参数都是非空字符，且只在后台线程调用。
    /// 这里不放 `catch_unwind`——发布档 `panic = "abort"`，拦不住，正确做法是别 panic。
    #[no_mangle]
    pub extern "system" fn Java_com_yekz_dshpocket_native_NativeShellBridge_call<'l>(
        mut env: JNIEnv<'l>,
        _class: JClass<'l>,
        method: JString<'l>,
        params: JString<'l>,
    ) -> jstring {
        if VM.get().is_none() {
            if let Ok(vm) = env.get_java_vm() {
                let _ = VM.set(vm);
            }
        }
        cache_sink(&mut env);
        let name = read(&mut env, &method);
        let args = read(&mut env, &params);
        let out = super::dispatch(&name, &args);
        match env.new_string(out) {
            Ok(s) => s.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    }

    pub fn push(kind: &str, payload: &Value) {
        let Some(vm) = VM.get() else { return };
        let Ok(mut env) = vm.attach_current_thread() else {
            return;
        };
        if SINK_CLASS.get().is_none() {
            cache_sink(&mut env);
        }
        let Some(sink) = SINK_CLASS.get() else { return };
        let Ok(local) = env.new_local_ref(sink.as_obj()) else {
            return;
        };
        let class = JClass::from(JObject::from(local));
        let Ok(k) = env.new_string(kind) else { return };
        let Ok(p) = env.new_string(payload.to_string()) else {
            return;
        };
        let args = [JValue::Object(&k), JValue::Object(&p)];
        let _ = env.call_static_method(
            class,
            "onEvent",
            "(Ljava/lang/String;Ljava/lang/String;)V",
            &args,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{LineStatus, Server};

    fn server(id: &str, name: &str) -> Server {
        Server {
            id: id.to_string(),
            name: name.to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn try_claim_lets_exactly_one_of_sixteen_threads_win_a_slot() {
        use std::sync::atomic::{AtomicU64, Ordering};
        use std::sync::{Arc, Barrier};

        let slot = Arc::new(AtomicU64::new(0));
        let barrier = Arc::new(Barrier::new(16));
        let winners = Arc::new(AtomicU64::new(0));
        let now = 10_000u64;
        let every_ms = 1_200u64;
        let mut handles = Vec::new();
        for _ in 0..16 {
            let slot = slot.clone();
            let barrier = barrier.clone();
            let winners = winners.clone();
            handles.push(std::thread::spawn(move || {
                barrier.wait();
                if try_claim(slot.as_ref(), now, every_ms) {
                    winners.fetch_add(1, Ordering::Relaxed);
                }
            }));
        }
        for h in handles {
            h.join().unwrap();
        }
        assert_eq!(
            winners.load(Ordering::Relaxed),
            1,
            "16 线程同时认领同一 slot 必须恰好 1 个成功"
        );
    }

    #[test]
    fn route_maps_every_shell_method_the_native_views_call() {
        assert_eq!(route("shell.bootstrap"), Some(Method::Bootstrap));
        assert_eq!(route("shell.status"), Some(Method::Status));
        assert_eq!(route("shell.sessions"), Some(Method::Sessions));
        assert_eq!(route("shell.archive"), Some(Method::Archive));
        // 原生代码查看器：按机器选线路拉文件内容，工作区内文件才放行。
        assert_eq!(route("shell.fetchFile"), Some(Method::FetchFile));
        assert_eq!(route("shell.fetchDiff"), Some(Method::FetchDiff));
        // 设置页与抽屉会调下面这些：漏一个，真机上就是「点了没反应」。
        assert_eq!(route("shell.saveServer"), Some(Method::SaveServer));
        assert_eq!(route("shell.deleteServer"), Some(Method::DeleteServer));
        assert_eq!(route("shell.openSession"), Some(Method::OpenSession));
        assert_eq!(route("shell.newSession"), Some(Method::NewSession));
        assert_eq!(route("shell.openExternal"), Some(Method::OpenExternal));
        assert_eq!(route("shell.checkUpdate"), Some(Method::CheckUpdate));
        assert_eq!(route("shell.notifySet"), Some(Method::NotifySet));
        assert_eq!(route("shell.notifySetKind"), Some(Method::NotifySetKind));
        assert_eq!(route("shell.setPollingPaused"), Some(Method::SetPollingPaused));
        // 顶栏模式按钮：Kotlin 读写视图模式都走这一条。
        assert_eq!(route("shell.viewMode"), Some(Method::ViewMode));
        // 设置页语言选择：Kotlin 读写界面语言都走这一条。
        assert_eq!(route("shell.language"), Some(Method::Language));
        // 前端日志上报通道：release WebView 吞 console，靠它把诊断送到日志页。
        assert_eq!(route("shell.logWrite"), Some(Method::LogWrite));
        // 按等级读日志：日志页点哪个等级就读哪份文件。
        assert_eq!(route("shell.logLevel"), Some(Method::LogLevel));
    }

    #[test]
    fn log_write_accepts_level_and_message() {
        // logWrite 是把前端日志送进 native_log 的唯一通道；参数解析不能把它吞掉。
        let out = dispatch("shell.logWrite", r#"{"level":"warn","message":"前端诊断测试"}"#);
        assert!(out.contains("\"ok\""), "写入成功要回 ok：{out}");
        let dump = crate::native_log::dump();
        assert!(dump.contains("[WARN] 前端诊断测试"), "日志里要有带等级的那行：{dump}");
    }

    #[test]
    fn notify_set_without_id_reports_the_reason() {
        // 空 id 会一路走到「这台电脑不存在」，报错指不到调用方；先拦在这里。
        let out = dispatch("shell.notifySet", "{}");
        assert!(out.contains("id 不能为空"), "{out}");
        let out = dispatch("shell.notifySetKind", "{}");
        assert!(out.contains("id 不能为空"), "{out}");
    }

    #[test]
    fn delete_server_without_id_reports_the_reason() {
        // 空 id 不该走到真删那一步：`retain(|s| s.id != "")` 会把没有 id 的机器全清掉。
        let out = dispatch("shell.deleteServer", "{}");
        assert!(out.contains("id 不能为空"), "{out}");
    }

    #[test]
    fn open_external_without_url_reports_the_reason() {
        let out = dispatch("shell.openExternal", "{}");
        assert!(out.contains("url 不能为空"), "{out}");
    }

    #[test]
    fn route_names_match_the_kotlin_bridge_calls() {
        // Kotlin 侧 `NativeShellBridge.submit("shell.xxx", ...)` 的字面量必须都能路由到，
        // 否则 JNI 那条路会静默返回 unknown method。
        for name in [
            "shell.bootstrap",
            "shell.status",
            "shell.sessions",
            "shell.saveServer",
            "shell.deleteServer",
            "shell.openSession",
            "shell.openExternal",
            "shell.checkUpdate",
            "shell.notifySet",
            "shell.notifySetKind",
            "shell.live",
            "shell.viewMode",
            "shell.setPollingPaused",
            "shell.lineFailed",
            "shell.suppressWebNav",
        ] {
            assert!(route(name).is_some(), "Kotlin 调了 {name}，Rust 这边没这条路由");
        }
    }

    #[test]
    fn server_fields_are_one_list_for_both_ends() {
        // 原生对话框拼 JSON 用的键必须就是这份清单：多一个少一个都会静默丢数据。
        assert_eq!(
            SERVER_FIELDS,
            [
                "id",
                "name",
                "lanUrl",
                "lanPin",
                "wanUrl",
                "wanPin",
                "tailcatUrl",
                "platform"
            ]
        );
        assert_eq!(DRAWER_LEVELS, ["server", "workspace", "session"]);
    }

    #[test]
    fn route_rejects_unknown_method() {
        assert_eq!(route("shell.nope"), None);
        assert_eq!(route(""), None);
    }

    #[test]
    fn dispatch_without_install_reports_the_reason() {
        // 不 install：不能静默返回空串，得让原生侧看见原因。
        let raw = dispatch("shell.bootstrap", "{}");
        assert!(
            raw.contains("shell not installed"),
            "未安装时应报 shell not installed，实际：{raw}"
        );
    }

    #[test]
    fn dispatch_rejects_unknown_method_before_touching_state() {
        let raw = dispatch("shell.nope", "{}");
        assert!(
            raw.contains("unknown method"),
            "未知方法要直接报错，实际：{raw}"
        );
    }

    #[test]
    fn status_payload_keeps_one_entry_per_server_even_offline() {
        let servers = vec![server("a", "书房"), server("b", "客厅")];
        let mut statuses = HashMap::new();
        statuses.insert(
            "a".to_string(),
            LineStatus {
                channel: "lan".to_string(),
                reachable: true,
                ms: 12,
                lan_ok: true,
                lan_ms: 12,
                wan_ok: false,
                wan_ms: 0,
                lan_note: String::new(),
                wan_note: "超时".to_string(),
                ..Default::default()
            },
        );
        let payload = status_payload(&servers, &statuses, None, 0);
        let list = payload
            .get("servers")
            .and_then(|v| v.as_array())
            .expect("servers 必须是数组");
        assert_eq!(list.len(), 2, "离线机器也要占位，否则顶栏会漏机器");
        assert_eq!(list[0]["online"], json!(true));
        assert_eq!(list[0]["lanMs"], json!(12));
        assert_eq!(list[1]["online"], json!(false));
        assert_eq!(list[1]["channel"], json!("offline"));
    }

    #[test]
    fn status_payload_carries_reachable_ms_and_beat() {
        let servers = vec![server("a", "书房")];
        let mut statuses = HashMap::new();
        statuses.insert(
            "a".to_string(),
            LineStatus {
                channel: "lan".to_string(),
                reachable: true,
                ms: 7,
                lan_ok: true,
                lan_ms: 7,
                beat: vec![crate::BeatSample {
                    at: 1_700_000_000_000,
                    ms: Some(7),
                    ch: "lan".to_string(),
                    level: crate::BEAT_FAST,
                }],
                ..Default::default()
            },
        );
        let list = status_payload(&servers, &statuses, None, 0)["servers"].clone();
        // 少这三样，原生壳心跳条画不出来、面板把「通着」写成「不可用」。
        assert_eq!(list[0]["reachable"], json!(true));
        assert_eq!(list[0]["ms"], json!(7));
        assert_eq!(list[0]["beat"][0]["level"], json!(2));
        assert_eq!(list[0]["beat"][0]["ms"], json!(7));
        assert_eq!(list[0]["beat"][0]["ch"], json!("lan"));
    }

    /// 面板要和「完整请求耗时」并排显示「纯链路延时」。
    /// 漏了这一样，面板只能写「—」，用户会以为没测到。
    #[test]
    fn status_payload_carries_conn_ms() {
        let servers = vec![server("a", "书房")];
        let mut statuses = HashMap::new();
        statuses.insert(
            "a".to_string(),
            LineStatus {
                channel: "wan".to_string(),
                reachable: true,
                ms: 108,
                wan_ok: true,
                wan_ms: 108,
                lan_conn_ms: None,
                wan_conn_ms: Some(62),
                ..Default::default()
            },
        );
        let list = status_payload(&servers, &statuses, None, 0)["servers"].clone();
        assert_eq!(list[0]["wanConnMs"], json!(62));
        assert_eq!(list[0]["lanConnMs"], json!(null), "回环不量，就该是 null");
    }

    /// 量不到就是 null：写 0 ms 在面板上读起来像「快到不用时间」。
    #[test]
    fn status_payload_keeps_conn_ms_null_when_unmeasured() {
        let servers = vec![server("a", "书房")];
        let mut statuses = HashMap::new();
        statuses.insert(
            "a".to_string(),
            LineStatus { channel: "offline".to_string(), ..Default::default() },
        );
        let list = status_payload(&servers, &statuses, None, 0)["servers"].clone();
        assert_eq!(list[0]["wanConnMs"], json!(null));
        assert_eq!(list[0]["lanConnMs"], json!(null));
    }

    #[test]
    fn bootstrap_payload_carries_version_platform_and_servers() {
        let servers = vec![server("a", "书房")];
        let payload = bootstrap_payload(&servers, "0.3.86", "android", &json!({ "notify": true }));
        assert_eq!(payload["version"], json!("0.3.86"));
        assert_eq!(payload["platform"], json!("android"));
        assert_eq!(payload["settings"]["notify"], json!(true));
        assert_eq!(payload["servers"].as_array().map(|a| a.len()), Some(1));
    }
}

#[cfg(test)]
mod numeric_field_tests {
    use super::*;

    #[test]
    fn numeric_fields_accept_numbers_and_strings() {
        // Kotlin 用 JSONObject 传的是数字。只读字符串会把端口读成 0，
        // 中继口登记不上，页面退化成直连真实地址。
        assert_eq!(field_u64(r#"{"port":47821}"#, "port"), 47821);
        assert_eq!(field_u64(r#"{"port":"47821"}"#, "port"), 47821);
        assert_eq!(field_u64(r#"{"port":null}"#, "port"), 0);
        assert_eq!(field_u64("{}", "port"), 0);
        assert_eq!(field_i64(r#"{"offsetMinutes":-480}"#, "offsetMinutes"), -480);
        assert_eq!(field_i64(r#"{"offsetMinutes":"-480"}"#, "offsetMinutes"), -480);
    }
}
