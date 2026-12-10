// DSH Pocket App 的 Rust 侧：地址簿持久化、线路探测、连接与后台回切。
//
// 一台电脑最多三条线路：内网、中转、Tailcat。线路判定只走 line.rs 的统一抽象。
// 连接优先内网；内网不通时按线路状态选可用的一条；连着外网时后台回探内网，
// 内网恢复后再切回去（用户从外面回到家不用手动点）。

// 同一份源码编译到三个目标：桌面（cfg(desktop)）、Android（cfg(mobile) / target_os=android）
// 和 cargo test（cfg(test)）。「只在手机桥上用」「只在测试里用」的条目在桌面发布构建里
// 会被 rustc 判为 dead_code。逐条加 cfg 门控要与三种配置对齐，成本高且无法在此验证
// Android 真机，因此在本 crate 根部统一关掉这一类结构性误报；真正的死代码仍由代码评审拦截。
#![allow(dead_code)]

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Read;
use std::net::ToSocketAddrs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

/// S2：统一入口回包的解析层。只做 JSON → 命令返回类型的形状转换，不重跑业务逻辑；
/// 业务真源留在 native_bridge::dispatch_inner 的 shell.* 分支里。
/// 数组回包（saveServer / deleteServer）不带信封，对象回包带 gen/identity，
/// 两种形状都必须吃下，否则桌面旧命令会因为这些附加字段解包失败。
#[derive(Clone)]
struct ShellReply(serde_json::Value);

/// S2：把统一 status_payload 与桌面旧前端的裸 HashMap 兼容键合成一份。
/// 纯函数，不碰共享状态，便于逐字段钉死形状。
fn merge_status_compat(
    mut payload: serde_json::Value,
    legacy: &HashMap<String, LineStatus>,
) -> serde_json::Value {
    if let Some(obj) = payload.as_object_mut() {
        for (id, ls) in legacy {
            obj.insert(id.clone(), serde_json::to_value(ls).unwrap_or(serde_json::Value::Null));
        }
    }
    payload
}

impl ShellReply {
    fn parse(raw: &str) -> Self {
        let value = serde_json::from_str(raw)
            .unwrap_or_else(|_| serde_json::json!({ "error": generated::i18n::t("统一入口回包不是合法 JSON", &[]) }));
        Self(value)
    }

    /// error 字段优先：任何失败都转成命令的 Err，不让前端把错误当正常值画出来。
    fn error(&self) -> Option<String> {
        self.0
            .get("error")
            .and_then(|v| v.as_str())
            .map(str::to_string)
    }

    /// 数组载荷：saveServer / deleteServer 回的是服务器列表。
    fn into_array(self) -> Result<Vec<serde_json::Value>, String> {
        if let Some(error) = self.error() {
            return Err(error);
        }
        self.0
            .as_array()
            .cloned()
            .ok_or_else(|| generated::i18n::t("统一入口回包不是数组", &[]))
    }

    /// 布尔字段：setLanCapable / setPollingPaused 回 capable / paused。
    fn bool_field(&self, key: &str, default: bool) -> bool {
        self.0
            .get(key)
            .and_then(|v| v.as_bool())
            .unwrap_or(default)
    }

    /// 字符串字段：viewMode 回归一后的 mode。读模式下没有 mode 就是错。
    fn string_field(&self, key: &str) -> Result<String, String> {
        if let Some(error) = self.error() {
            return Err(error);
        }
        self.0
            .get(key)
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .ok_or_else(|| generated::i18n::t("统一入口回包缺少 {key}", &[("key", key)]))
    }

    /// 任意载荷：live / sessions / status 回的是对象，读不到时按 None 处理。
    fn into_object(self) -> Option<serde_json::Value> {
        if self.error().is_some() || !self.0.is_object() {
            return None;
        }
        Some(self.0)
    }
}

/// 三条连接线路（内网 / 中转 / Tailcat）的统一抽象。见 docs/方案/2026-11-18-连接线路统一抽象.md。
mod line;

mod switch;
mod view_state;
/// 安卓原生壳的数据桥（Kotlin ↔ Rust）。见 docs/方案/2026-11-15-安卓原生化壳.md。
mod native_bridge;
mod shell_api;
mod shell_config;
mod debug_http;
mod native_log;
/// i18n 生成物：由 node tools/generate-i18n.mjs 产出，禁手改。
mod generated;

use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, Url};
#[cfg(desktop)]
use tauri::webview::WebviewBuilder;
#[cfg(desktop)]
use tauri::{LogicalPosition, LogicalSize, WebviewUrl};

/// 原生模式启动时不让 WebView 去拉 DSH 整页：那一页只是中继目标与 SSE 的宿主，
/// 原生聊天页自己有 history/stream/stats 端点，加载它纯属白占慢链路带宽。
/// nav 权威、seq、lineRelay 照常下发——Kotlin 收到后仍能登记中继目标并唤醒原生聊天页。
static SUPPRESS_WEB_NAV: AtomicBool = AtomicBool::new(false);

/// 原生壳设置导航抑制：true=只登记不加载，false=恢复真实导航。
pub(crate) fn set_suppress_web_nav(suppress: bool) {
    SUPPRESS_WEB_NAV.store(suppress, Ordering::Relaxed);
}

pub const POLL_SECS: u64 = 10;
/// 内网探测超时。局域网 RTT 是毫秒级：800ms 还没回就是真的不通，没必要陪着等 3 秒。
/// 改前内网/公网共用 3 秒——手机在蜂窝上探内网、或内网掉线时，每次都要干等满额。
pub const PROBE_TIMEOUT_LAN_MS: u64 = 800;
/// 公网探测超时。要过中转（外网 RTT + TLS 握手），给 3 秒。
pub const PROBE_TIMEOUT_WAN_MS: u64 = 3000;
/// 纯链路延时（TCP 握手）的超时。握手比完整请求早结束，给一半就够，
/// 免得后台轮询因为一个连不上的地址卡住整轮探测。
pub const PROBE_TIMEOUT_CONN_MS: u64 = 800;

/// DNS 解析的上界。
///
/// ureq 的 `.timeout()` 管不到 getaddrinfo：Wi-Fi 一断，系统解析器可能把一次查询挂
/// 十几秒。那段时间里「切换中」就一直挂着，用户看到的是「拔了网半分钟没反应」。
/// 这里自己给解析设上限，超了就当这条线不通并写清原因。
pub const PROBE_TIMEOUT_DNS_MS: u64 = 1_200;

/// 电脑端在 `?pocket-check=1` 响应上带回来的插件集合版本头。
///
/// 与 `lib/plugin-rev.mjs` 的 `PLUGIN_REV_HEADER` 是同一份契约，改名要两边一起改。
pub const PLUGIN_REV_HEADER: &str = "x-dsh-pocket-plugin-rev";
/// 一次「打开」从点击到发出导航的总预算。改前最坏是「探内网 3s + 验本线密码 3s +
/// 验另一条线 3s」的串行 9 秒，用户只看到转圈。并发之后正常情况 ≤3s，
/// 这里再兜一条总时限：超过它就不再为了「换条线试试」继续追加等待。
const CONNECT_DEADLINE_MS: u64 = 5000;

/// 后台轮询的最长退避倍数（2^MAX_BACKOFF）：一台电脑连续不通时，轮询间隔从 10s
/// 逐步拉到 320s。改之前不管通不通都是死板的 10s，一条失效的公网线一天要白打
/// 8640 次请求、烧 7 小时的无谓超时等待。
const MAX_BACKOFF: u32 = 5;
/// 网线指纹（建一个 UDP socket 探出口 IP）的采集间隔。
///
/// 判「换网」必须主动探，但每秒一次在手机上等于让 CPU 与射频一直醒着：后台时
/// 一天约 8.6 万次 socket 创建，是发烫的主要来源。5 秒对切 Wi-Fi / 切蜂窝仍然够快。
const NET_FP_INTERVAL: Duration = Duration::from_secs(5);
/// 桌面端最多同时保留几个「电脑页面」webview。
///
/// 改之前是「每台电脑 × 每条线」各一个且永不销毁：3 台双线机器 = 6 个常驻 WebView，
/// 每个 80–200 MB，峰值 0.5–1.2 GB，且隐藏页里的定时器/WebSocket/动画照跑。
/// 用户真正在看的只有一个，留 2 个足够覆盖「随手切回去」的场景。
#[cfg(desktop)]
const MAX_POCKET_VIEWS: usize = 2;
/// 一键分屏最多横排几格。
///
/// 每个格子都是一个完整 WebView（80–200 MB 常驻），而且各自跑着 DSH 的
/// 定时器 / WebSocket。6 台已经要吃 0.5–1.2 GB，再多就不是「分屏」而是自杀了。
/// 超出的电脑不参与本次分屏，用户可以关掉几台再加。
#[cfg(desktop)]
const SPLIT_MAX: usize = 6;
/// 分屏相邻两格之间留出的可见缝（逻辑像素）。
///
/// 每个格子是一个原生子 webview，盖在主窗口的本地页面之上；DOM 事件没法跨格子传，
/// 所以把拖动用的分割条放在这条缝里——那里露出的正是有 Tauri IPC 的本地页面。
#[cfg(desktop)]
const SPLIT_GAP: f64 = 10.0;
/// 拖动时每格的最小宽度（逻辑像素），除以窗口宽得到归一化最小占比。
#[cfg(desktop)]
const SPLIT_MIN_CELL_PX: f64 = 120.0;
/// 会话全览最多铺几格。每格是一个完整 WebView（80–200 MB 常驻），
/// 12 格已经很吃内存；再多的进行中会话等下一轮同步（关掉几格后）再补。
#[cfg(desktop)]
const OVERVIEW_MAX: usize = 12;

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
    /// 直连隧道的 `tc…` 地址（电脑端 tailcat 助手生成，扫码或粘贴得到）。
    ///
    /// 空串＝这台电脑没开直连隧道，App 就不去试这条线。地址本身既是定位器
    /// 也是凭据（内含 WireGuard 预共享密钥），所以按密码对待，不进日志。
    #[serde(default)]
    pub tailcat_url: String,
    // 这台电脑是什么系统：`darwin` / `win32` / `linux`，空串表示「自动」。
    // 地址簿里存一份是因为图标和通知开关都要它，而机器离线时拿不到它的会话快照。
    #[serde(default)]
    pub platform: String,
}

// 加了 PartialEq：后台轮询靠它判断「这份状态和上次广播的一不一样」，
// 一样就不再 emit（改前是每 10 秒无条件全量广播，前端收到就整表重建）。
#[derive(Clone, Debug, Default, Serialize, PartialEq)]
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
    /// 纯链路延时：只量 TCP 握手那一圈，不含 TLS、不含 HTTP。各线路量一次——
    /// 抽屉里每格都要显示链路数，混着完整请求会读不懂。
    /// 量不到是 `None`（回环地址不量），面板写「—」，不写 0。
    pub lan_conn_ms: Option<u64>,
    pub wan_conn_ms: Option<u64>,
    /// Tailcat 直连线路。三层次序固定：内网 / 中转 / Tailcat。
    /// 这条线由 Kotlin 侧的 TailcatBridge 起隧道后在回环开转发口，
    /// Rust 探的是那个回环口——探通了就说明「手机 ↔ 电脑」的直连可用。
    pub tailcat_ok: bool,
    pub tailcat_ms: u64,
    pub tailcat_note: String,
    pub tailcat_conn_ms: Option<u64>,
    /// Tailcat 转发在回环上的入口（`http://127.0.0.1:<port>`）。空串＝隧道没起。
    /// 会话层与页面入口据此把 tailcat 当一条可拉的线路，地址由 Kotlin 上报的端口生成。
    pub tailcat_base: String,
    /// 电脑端插件集合的版本哈希。手机端拿它判「插件包换代了没有」：变了就清插件缓存。
    /// 空串＝老版本插件不报，此时不动缓存（宁可用旧，也不要每次清空重下）。
    pub plugin_rev: String,
    /// 心跳窗口：最近 BEAT_WINDOW 次探测，一格一次。抽屉画最近 16 格，
    /// 诊断面板按时间窗画 5 分钟折线。空表示还没探过。
    pub beat: Vec<BeatSample>,
    /// 正在换网/等首次探测结论。抽屉据此把延迟换成「切换中」，
    /// 而不是继续显示上一张网的旧读数。
    ///
    /// 由 [`mark_network_changed`] 置 true，该机下一轮探测写回时置 false。
    /// 只有真信号才让界面说「切换中」——猜出来的进度会让用户以为卡住了。
    pub switching: bool,
}

/// 一格心跳。一次探测一格，**不是**每次轮询一格的近似值——探不通也记一格。
///
/// `level` 由延迟断定，三档：`BEAT_FAST` 畅通、`BEAT_SLOW` 延时高、`BEAT_DOWN` 不通。
/// 判定放在 Rust 一处，Kotlin 与网页都只认 level，不再各写一份阈值。
#[derive(Clone, Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BeatSample {
    /// 探测时刻（毫秒时间戳）。面板据此把格子放回真实时间轴上。
    pub at: u64,
    /// 这次探测的延迟。探不通是 `None`（序列化成 null）——不能写 0，0ms 会被读成「极快」。
    pub ms: Option<u64>,
    /// 这次走的线路：lan | wan | offline。
    pub ch: String,
    /// 三档：BEAT_FAST | BEAT_SLOW | BEAT_DOWN。
    pub level: u8,
}

/// 心跳窗口长度：最近 60 次探测。按 10 秒一轮算是 10 分钟，够面板画 5 分钟还有余量。
pub const BEAT_WINDOW: usize = 60;
/// 延迟不超过它就记作畅通。超过就降一档，但不代表不通。
pub const BEAT_FAST_MS: u64 = 80;
/// 畅通。
pub const BEAT_FAST: u8 = 2;
/// 通了但慢。
pub const BEAT_SLOW: u8 = 1;
/// 探不通。
pub const BEAT_DOWN: u8 = 0;

/// 把一格记进窗口，超过窗口长度就丢最旧的。环形语义靠这一处，别处不再裁。
pub fn beat_push(beat: &mut Vec<BeatSample>, sample: BeatSample) {
    beat.push(sample);
    if beat.len() > BEAT_WINDOW {
        let drop = beat.len() - BEAT_WINDOW;
        beat.drain(0..drop);
    }
}

/// 由一次探测结果造一格：通的记延迟，不通的留空并降到底档。
pub fn beat_sample(st: &LineStatus, at: u64) -> BeatSample {
    let level = if !st.reachable {
        BEAT_DOWN
    } else if st.ms <= BEAT_FAST_MS {
        BEAT_FAST
    } else {
        BEAT_SLOW
    };
    BeatSample {
        at,
        // reachable=true 但还没量到延迟时 ms=0；0ms 不能显示成「极快」，留 null。
        ms: (st.reachable && st.ms > 0).then_some(st.ms),
        ch: st.channel.clone(),
        level,
    }
}

/// 给一次探测领单调序号。必须在网络 I/O **之前**调用：
/// 锁外并发探测的完成顺序不等于发起顺序，写回时再领号就分不出新旧了。
fn reserve_probe_seq(st: &mut AppState) -> u64 {
    st.probe_seq_next = st.probe_seq_next.wrapping_add(1);
    st.probe_seq_next
}

/// 探完把结果写回状态，顺手记一格心跳。
///
/// 看门狗、手动重探、整轮重探三处共用：三处都自己写，就会有一处忘了带历史，
/// 抽屉里的心跳条会在那次重探后凭空变短。
///
/// `seq` 是发起探测时领的序号。慢的旧探测可能比新探测晚写回；序号小的
/// 不覆盖大的，也不记心跳格，否则界面会从新结果倒退回去。
fn store_probe(st: &mut AppState, id: &str, ls: LineStatus, seq: u64) -> LineStatus {
    if let Some(&last) = st.probe_seq.get(id) {
        if seq < last {
            return st.status.get(id).cloned().unwrap_or_default();
        }
    }
    st.probe_seq.insert(id.to_string(), seq);
    let mut next = ls;
    // 这一轮探测给了新网的结论，「切换中」到此结束。
    next.switching = false;
    next.beat = st.status.get(id).map(|p| p.beat.clone()).unwrap_or_default();
    let sample = beat_sample(&next, now_ms());
    beat_push(&mut next.beat, sample);
    st.status.insert(id.to_string(), next.clone());
    next
}

/// WebView 复核回写的字段白名单。只接受这些键，前端多塞的字段一律被 serde 丢弃，
/// 防止页面把后端内部状态（如心跳窗口）整表替换掉。camelCase 与 LineStatus 线上形状一致。
#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProbeStatusPatch {
    /// fetch 前从 `reserve_webview_probe_seq` 领的序号。JS 必须原样带回；
    /// 0 留给旧调用方（回写时才领号），新路径一律带非零值。
    #[serde(default)]
    pub seq: u64,
    #[serde(default)]
    pub channel: String,
    #[serde(default)]
    pub reachable: bool,
    #[serde(default)]
    pub ms: u64,
    #[serde(default)]
    pub lan_ok: bool,
    #[serde(default)]
    pub lan_ms: u64,
    #[serde(default)]
    pub wan_ok: bool,
    #[serde(default)]
    pub wan_ms: u64,
    #[serde(default)]
    pub lan_note: String,
    #[serde(default)]
    pub wan_note: String,
}

/// WebView 复核回写的核心逻辑。以 st.status 现有值为基底，只覆盖白名单字段，
/// 再走序号仲裁并记一格心跳，让面板（读心跳）与卡片（读 effectiveStatus）看到一致的可达性。
fn apply_webview_fallback(st: &mut AppState, id: &str, patch: ProbeStatusPatch) -> Result<LineStatus, String> {
    if !st.servers.iter().any(|s| s.id == id) {
        return Err(generated::i18n::t("电脑不存在", &[]));
    }
    let mut next = st.status.get(id).cloned().unwrap_or_default();
    next.channel = patch.channel;
    next.reachable = patch.reachable;
    next.ms = patch.ms;
    next.lan_ok = patch.lan_ok;
    next.lan_ms = patch.lan_ms;
    next.wan_ok = patch.wan_ok;
    next.wan_ms = patch.wan_ms;
    next.lan_note = patch.lan_note;
    next.wan_note = patch.wan_note;
    // patch.seq 是 JS 在 fetch 前从 reserve_probe_seq 领的号，原样带回参与仲裁；
    // 没带（旧调用方）才在这里补领，兼容旧版页面。
    let seq = if patch.seq > 0 { patch.seq } else { reserve_probe_seq(st) };
    Ok(store_probe(st, id, next, seq))
}

/// fetch 前领序号：WebView 的复核是「先 fetch、后回写」，回写时再领号就分不出新旧。
/// 调用方拿到这个数后必须放进 `apply_webview_probe` 的 patch.seq 原样带回。
#[tauri::command]
fn reserve_webview_probe_seq(state: tauri::State<Shared>) -> u64 {
    let mut st = state.lock().unwrap_or_else(|e| e.into_inner());
    reserve_probe_seq(&mut st)
}

/// WebView 侧 fetch 复核的结果回写 Rust 状态与心跳。
///
/// 安全边界：本命令与 probe_now / set_lan_capable 同级，没有新增网络监听面。
/// 安全靠三件事：id 必须在地址簿存在、字段白名单（ProbeStatusPatch）、
/// 以及 store_probe 的序号仲裁（慢的旧回写不覆盖新探测）。
/// 不在应用层做 token 校验：现有命令都没有，引入会造成不一致。
#[tauri::command]
fn apply_webview_probe(app: AppHandle, state: tauri::State<Shared>, id: String, patch: ProbeStatusPatch) -> Result<LineStatus, String> {
    let ls = {
        let mut st = state.lock().unwrap_or_else(|e| e.into_inner());
        apply_webview_fallback(&mut st, &id, patch)?
    };
    emit_status_if_changed(&app, state.inner());
    Ok(ls)
}

impl LineStatus {
    /// 某条线这一刻通没通。
    ///
    /// 线路判定只走这一处：以前调用方写 `if channel == "wan" { wan_ok } else { lan_ok }`，
    /// 而线上名有 lan/relay/tailcat 三种——`relay` 与 `tailcat` 都落进 else 去读内网，
    /// 于是「内网从不通变通」被误判成「当前线路恢复」，页面无故重载。
    fn ok_for(&self, line: line::LineId) -> bool {
        match line {
            line::LineId::Lan => self.lan_ok,
            line::LineId::Relay => self.wan_ok,
            line::LineId::Tailcat => self.tailcat_ok,
        }
    }

    /// 某条线这一刻的完整请求耗时。不通时是 0。
    fn ms_for(&self, line: line::LineId) -> u64 {
        match line {
            line::LineId::Lan => self.lan_ms,
            line::LineId::Relay => self.wan_ms,
            line::LineId::Tailcat => self.tailcat_ms,
        }
    }

    /// 两条线都探一遍：内网优先，内网不通再看公网。两条都记下各自结果与失败原因。
    ///
    /// `lan_capable` 来自界面（手机没连 Wi-Fi 时是 false）：这种情况下内网绝对不可达，
    /// 直接判定失败并写清原因，省掉 3 秒超时——否则用户看到的是转很久圈然后「超时」。
    ///
    /// 内网、公网两路**并发**探（改前是串行：1 台机器最坏 3s+3s=6s，3 台就 18s，
    /// 比 10 秒轮询间隔还长，看门狗线程永远不空闲）。并发后最坏仍是 3s。
    /// `tailcat_states` 是手机侧各条隧道的上报，一条对应一台电脑；按地址找自己那条。
    fn probe_server(server: &Server, lan_capable: bool, tailcat_states: &[line::TailcatState]) -> Self {
        // 三条线路统一走 LineAdapter：加线路只改 line::lines_for，这里不再按线路
        // 写 if/else。每个 adapter 自己说清入口、密码、跳过理由和怎么探。
        use line::ProbeCtx;
        let own = tailcat_state_for(tailcat_states, &server.tailcat_url);
        let ctx = ProbeCtx {
            lan_capable,
            tailcat: &own,
        };
        let lines = line::lines_for(server);
        let probes = line::measure_all(&lines, &ctx);

        let mut st = Self::default();
        // wire 字段保留：Kotlin/网页还按 lan/wan 读，tailcat 走自己的一列。
        // 统一来源只有上面那次 adapter 探测，不再有第二套 if 分支。
        let lan = probes.get(&line::LineId::Lan).cloned().unwrap_or_default();
        let relay = probes.get(&line::LineId::Relay).cloned().unwrap_or_default();
        let tail = probes.get(&line::LineId::Tailcat).cloned().unwrap_or_default();
        st.lan_ok = lan.ok;
        st.lan_ms = lan.ms;
        st.lan_note = lan.note;
        st.wan_ok = relay.ok;
        st.wan_ms = relay.ms;
        st.wan_note = relay.note;
        st.tailcat_ok = tail.ok;
        st.tailcat_ms = tail.ms;
        st.tailcat_note = tail.note;
        st.plugin_rev = [lan.plugin_rev.clone(), relay.plugin_rev.clone(), tail.plugin_rev.clone()]
            .into_iter()
            .find(|rev| !rev.is_empty())
            .unwrap_or_default();
        st.lan_conn_ms = lan.conn_ms;
        st.wan_conn_ms = relay.conn_ms;
        st.tailcat_conn_ms = tail.conn_ms;

        // Tailcat 的回环入口只归给地址匹配的那台电脑；别的机器不能共用这个口。
        if let Some(base) = resolve_tailcat_base(&own, &server.tailcat_url) {
            st.tailcat_base = base;
        }
        match line::pick_channel(&probes) {
            Some(id) => {
                let chosen = probes.get(&id).cloned().unwrap_or_default();
                st.channel = id.as_str().to_string();
                st.reachable = true;
                st.ms = visible_ms(chosen.ms, chosen.conn_ms);
            }
            None => st.channel = "offline".into(),
        }
        st
    }
}

/// 手机没连 Wi-Fi（或没联网）时给内网写的失败原因。
pub fn lan_no_wifi_note() -> String {
    generated::i18n::t("手机没连 Wi-Fi，内网连不上", &[])
}

/// 「没 Wi-Fi」这个判断的**基础**有效期。过期后照常探一次内网：
/// 手机重新连上 Wi-Fi 时界面可能不在我们手里，只有真实探测能把线路切回来。
pub const CAPABILITY_TTL: Duration = Duration::from_secs(25);
/// 内网连续探不通时，「没 Wi-Fi」这个判断能延长到多久（上限）。
///
/// 改前 CAPABILITY_TTL 是死的 25 秒：手机在蜂窝上时，后台每 25 秒仍会认认真真打一次
/// 注定失败的 3 秒内网探测——一天约 2880 次 × 3 秒（合计 2.4 小时白白占着一个线程）。
const CAPABILITY_TTL_MAX: Duration = Duration::from_secs(300);

/// 当前「没 Wi-Fi」判断该信多久：连续失败越多越久（25s → 50s → … → 300s）。
/// 一旦界面报告重新连上 Wi-Fi（`set_lan_capable(true)`）或内网探通，立刻回到 25s。
fn capability_ttl(st: &AppState) -> Duration {
    let factor = 1u32 << st.lan_fail_streak.min(4);
    (CAPABILITY_TTL * factor).min(CAPABILITY_TTL_MAX)
}

/// 当前是否「可能连得通内网」：界面说没 Wi-Fi 也只信 capability_ttl 这么久。
fn lan_capable_now(st: &AppState) -> bool {
    if st.lan_capable {
        return true;
    }
    match st.lan_capable_at {
        Some(at) => at.elapsed() >= capability_ttl(st),
        None => true,
    }
}

/// 内网连续失败该记多少次：只有真探过才算失败。
///
/// `probe_server` 在「判定没 Wi-Fi」时整个跳过内网探测，`lan_ok` 恒为 false；
/// 把它当失败会让 streak 一路涨到 5，`capability_ttl` 锁死在 300 秒，
/// 回到 Wi-Fi 后最长 5 分钟仍显示「内网不通」。跳过就保持原值。
fn next_lan_fail_streak(prev: u32, lan_ok: bool, lan_probed: bool) -> u32 {
    if lan_ok {
        0
    } else if lan_probed {
        prev.saturating_add(1)
    } else {
        prev
    }
}

/// 一轮里所有机器的内网结果合成一个全局 streak，结果与机器遍历顺序无关。
/// 每项是本机的 (lan_ok, lan_probed)。只要有一台内网通就归零（说明 Wi-Fi 还在）；
/// 否则只要有机器真探过内网失败就加一（整轮算一次，不按机器数累加）；
/// 全是被跳过的探测则信息不足，保持原值。
fn fold_lan_fail_streak(prev: u32, results: &[(bool, bool)]) -> u32 {
    if results.iter().any(|&(lan_ok, _)| lan_ok) {
        0
    } else if results.iter().any(|&(_, lan_probed)| lan_probed) {
        prev.saturating_add(1)
    } else {
        prev
    }
}


///
/// 这是「切网慢」的核心修复。改前全靠 10 秒轮询 + 连续两轮判定 + 90 秒冷却，
/// Wi-Fi↔蜂窝 一次切换要几十秒才反映到界面上。现在事件一到就：
/// - 退避计数归零（立刻探，不再等 320s）
/// - 「没 Wi-Fi」的缓存作废（回 Wi-Fi 不再等 25–300s 才探内网）
/// - 回切防抖清零、冷却作废（跨网切换不受 90 秒惩罚）
/// - `net_rev` +1，轮询线程据此清掉 next_due 并补两次快速复探
fn mark_network_changed(st: &mut AppState) {
    st.net_rev = st.net_rev.wrapping_add(1);
    // 乐观假设：新网络可能就是 Wi-Fi。立刻允许探内网，让真实探测说话。
    st.lan_capable = true;
    st.lan_capable_at = None;
    st.lan_fail_streak = 0;
    // 换网：候选线路作废（旧线路的读数不可比），但冷却与频率窗口保留——
    // 那是已经花掉的切换预算，不该因为换网就清零，否则双 WAN 起伏时防抖形同虚设。
    for state in st.switch_state.values_mut() {
        state.on_network_changed();
    }
    // 没有 active 就没有可切的线。留着这个信号会在下次连接时被 switch::decide
    // 当成「刚换过网」，绕过切换冷却，所以只在真有线路时标记。
    st.net_changed_pending = st.active.is_some();
    // 换了网，上一张网的延迟读数就作废了：抽屉与顶栏据此写「切换中」，
    // 而不是继续显示旧数字骗用户「还是通的」。下一轮探测写回时清掉（见 store_probe）。
    for ls in st.status.values_mut() {
        ls.switching = true;
    }
    for mem in st.probe_mem.values_mut() {
        mem.ok = true;
        mem.fail_streak = 0;
    }
}

/// 取走本轮的换网信号。没有 active 时直接丢弃，不让无人消费的信号
/// 留到下一次连接后绕过切换冷却。有 active 时也只读一次，避免同一件事反复触发乐观切换。
fn consume_net_changed(st: &mut AppState) -> bool {
    if st.active.is_none() {
        st.net_changed_pending = false;
        return false;
    }
    std::mem::take(&mut st.net_changed_pending)
}

/// 当前默认出口的源地址，当作「网络指纹」：换 Wi-Fi / 切蜂窝 / 换热点都会换一个。
///
/// 用 UDP `connect` 取本端地址——只查一次路由表，**一个包都不发**，不产生流量。
/// 这样不写任何 Android/iOS 原生代码就能拿到「系统网络变了」；1 秒采样一次，
/// 切换后 ≤1 秒发现。（界面侧的 `online`/`connection change` 事件走同一条命令，
/// 两条来源互补：网页事件即时，指纹兜住「两种网络同时在线、网页事件不响」的情况。）
fn net_fingerprint() -> Option<String> {
    let sock = std::net::UdpSocket::bind(("0.0.0.0", 0)).ok()?;
    sock.connect(("223.5.5.5", 53)).ok()?;
    sock.local_addr().ok().map(|a| a.ip().to_string())
}

/// 距离上次采集是否已到节流间隔（见 [`NET_FP_INTERVAL`]）。
fn net_fp_due(elapsed: Duration) -> bool {
    elapsed >= NET_FP_INTERVAL
}

/// 一条线最近一次探测结论 + 连续失败次数，用来算轮询退避。
#[derive(Clone, Debug, Default)]
struct ProbeMemory {
    /// 上一次是否探测成功
    ok: bool,
    /// 连续失败次数（成功即清零）
    fail_streak: u32,
}

impl ProbeMemory {
    /// 这台电脑下一轮该等多久：全通就按基础间隔，全不通则指数退避（10s→320s）。
    /// 取两条线里**较好**的那条来决定——只要有一条通着，就没必要退避。
    fn interval_secs(&self) -> u64 {
        match self.fail_streak {
            0 => POLL_SECS,
            n => POLL_SECS.saturating_mul(1u64 << n.min(MAX_BACKOFF as u32)),
        }
    }
}

/// SSE 推流信号总线：把「任一机器来了一帧」合并成一次聚合，把「地址簿 / 网络 / 前台变了」
/// 广播给订阅线程重连。两个 Condvar 分开，推流帧只唤醒聚合线程，不惊动订阅线程。
pub(crate) struct SessionsBus {
    state: Mutex<SessionsBusState>,
    wake_agg: Condvar,
    wake_sub: Condvar,
}

struct SessionsBusState {
    /// 有待聚合的推流信号。一次改名会来好几帧，合并成一次重算。
    dirty: bool,
    /// 地址簿 / 网络 / 前台状态版本。订阅线程发现自己那条 gen 过期就收线退出。
    gen: u64,
}

impl SessionsBus {
    fn new() -> Self {
        Self {
            state: Mutex::new(SessionsBusState { dirty: false, gen: 0 }),
            wake_agg: Condvar::new(),
            wake_sub: Condvar::new(),
        }
    }

    fn gen(&self) -> u64 {
        self.state.lock().unwrap_or_else(|e| e.into_inner()).gen
    }

    /// 推流来了一帧：只置 dirty 并唤醒聚合线程，订阅线程不必动。
    fn signal(&self) {
        let mut s = self.state.lock().unwrap_or_else(|e| e.into_inner());
        s.dirty = true;
        self.wake_agg.notify_one();
    }

    /// 地址簿 / 网络 / 前台状态变了：订阅线程按新 gen 重连，聚合线程也立刻跑一轮。
    fn bump_gen(&self) {
        {
            let mut s = self.state.lock().unwrap_or_else(|e| e.into_inner());
            s.gen = s.gen.wrapping_add(1);
            s.dirty = true;
        }
        self.wake_agg.notify_one();
        self.wake_sub.notify_all();
    }

    /// 聚合线程：有 dirty 就消费掉立刻返回，否则等推流信号或兜底超时。
    fn wait(&self, timeout: Duration) {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if guard.dirty {
            guard.dirty = false;
            return;
        }
        let (mut guard, _) = self.wake_agg.wait_timeout(guard, timeout).unwrap();
        guard.dirty = false;
    }

    /// 订阅线程：等 gen 变化 / 前台恢复的信号，超时也返回好重新检查状态。
    fn wait_signal(&self, timeout: Duration) {
        let guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let _ = self.wake_sub.wait_timeout(guard, timeout).unwrap();
    }
}

/// 一次「打开某台电脑的某条会话」的唯一权威。
///
/// 以前这一个事实散在六处：st.active、pocket://status 推送、中继 target、URL 参数、
/// pending_sessions（手机 key 恒 "main"）、页面 DOM 标记。切电脑时六处各自写，
/// 任一处慢一拍就是白屏 / 错会话 / 卡几秒。现在只写这里一次，其余全是派生：
///   - active = (server_id, channel) 只读缓存，仅在 set_nav_target 内同步；
///   - 中继 target = f(server_id, channel)；端口 = relay_port；
///   - URL 生成时就带齐 token/pending；pending 用 seq 做乱序 guard；
///   - 页面 DOM 校验带 seq，旧回合的加载不能偷走新点击的待办。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct NavTarget {
    /// 单调递增。每次打开会话 +1，用来给异步回包 / 待办消费排序。
    seq: u64,
    server_id: String,
    session_id: String,
    workspace: String,
    channel: String,
    /// 这次导航用的回环端口（0 = 没经中继，走真实地址）。
    relay_port: u16,
    /// 已经拼好 token 参数的完整入口地址。
    url: String,
}

/// 一台机器上一次成功读到的项目与会话，按机器 id 落盘保存。
///
/// 抽屉在断连后仍要画出「上次看到的项目和会话」：只靠上一轮内存快照的话，
/// App 一重启就全空，用户会以为会话被删了。`at` 是读到它的时刻，界面据此说明
/// 「这是缓存」而不是当前状态。
#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct CachedWorkspaces {
    at: u64,
    workspaces: serde_json::Value,
}

pub(crate) struct AppState {
    servers: Vec<Server>,
    /// 桌面本地壳报告的会话区矩形（逻辑像素，相对窗口左上）。
    /// 子 WebView 只占这一块，壳（竖条/抽屉/底栏）留在本地页。
    /// None 表示还没报告，定位回退到整窗（兼容老前端）。
    stage_bounds: Option<(f64, f64, f64, f64)>,
    /// 桌面本地壳的抽屉是否展开。冷启动默认展开；远程 webview 的内容区宽度按它算。
    /// 前端上报坐标在真机上有时不可靠，改由 Rust 自己记住开合状态。
    drawer_open: bool,
    /// 本地壳当前视图。settings / chat 由本地页自己画，会话区子 WebView 必须让位。
    shell_view: String,
    /// 本地页弹窗（主题色等）是否打开。弹窗只临时让位，关闭后恢复原会话。
    shell_modal: bool,
    /// 当前连的是哪台、走哪条线（NavTarget 的派生只读缓存）。
    active: Option<(String, String)>, // (server id, channel)
    /// 「当前打开哪台电脑的哪个会话」的唯一权威。见 NavTarget。
    nav_target: Option<NavTarget>,
    /// NavTarget 序号的单调源。
    nav_seq_next: u64,
    /// Kotlin 最近一次回执的 nav seq。验证钩子据此判断「导航目标已落地」，
    /// 也能诊断「Rust 推了但 Kotlin 没收到」这类跨线程丢事件。
    nav_acked_seq: u64,
    /// 每个待办 label 最后接受的 nav seq。on_page_load 只消费 seq 匹配的待办，
    /// 避免手机上恒 "main" 的 key 被后一次点击覆盖后，旧的加载回合把它偷走。
    pending_seq: HashMap<String, u64>,
    status: HashMap<String, LineStatus>,
    /// 界面报告的「当前网络能不能到局域网」：手机连蜂窝时 false，探测前直接判内网不通。
    lan_capable: bool,
    /// 上一次收到界面「有没有 Wi-Fi」的时刻。这只是一次**快照**：
    /// 手机切回 Wi-Fi 时界面可能已经换成远程页面（我们的 JS 不在跑），
    /// 没人来更新它，所以用过一阵子就得让真实探测重新说话。
    lan_capable_at: Option<Instant>,
    /// 内网连续探不通的次数：驱动 [`capability_ttl`] 的自适应退避。
    lan_fail_streak: u32,
    /// App 退到后台（窗口不可见）时暂停后台轮询——用户看不见时没必要探测。
    polling_paused: bool,
    /// 每台电脑的探测历史，驱动 [`ProbeMemory::interval_secs`]。
    probe_mem: HashMap<String, ProbeMemory>,
    /// 上一次广播出去的 status 快照：和新的逐字段比，没变就不 emit。
    last_emitted: HashMap<String, LineStatus>,
    /// 上一次广播出去时「当前在用哪台电脑的哪条线」。
    ///
    /// 单看 `status` 不够：换线后两条线的探测结果可能一模一样（都通、延迟接近），
    /// 而手机端的转发目标跟着 active 走——漏比这一项，换了线却不推状态，
    /// 中继就一直转旧线路，表现是「切了没反应」。
    last_emitted_active: Option<(String, String)>,
    /// 每台机器一份换线状态：候选线路、冷却、频率窗口都按机器隔离。
    ///
    /// 改前是一个全局 `switch_streak` + `last_switch_at`：两台机器同时在线时，
    /// 一台的抖动会清掉另一台的计数，而且不校验「连续两轮是不是同一条目标线」。
    switch_state: HashMap<String, switch::SwitchState>,
    /// 这一轮是不是刚换过网。决策时读一次就清，避免同一件事反复触发「乐观切换」。
    net_changed_pending: bool,
    /// 「网络环境变过几次」的版本号：系统/界面一报变更就 +1。
    ///
    /// 轮询线程本地记着上次见到的值，发现变了就清空 next_due、安排两次快速复探——
    /// 这样「切网」不必等某个 10 秒的轮询周期，也不必等 320 秒的退避。
    net_rev: u64,
    /// 某台电脑的会话接口刚回过 401/429（密码不对或被临时锁）时的冷却到期时刻。
    ///
    /// 没有它就会变成自我锁定：App 每 10 秒拿同一个 `?token=` 去试，而代理把每次
    /// 错误的 `?token=` 都算一次密码尝试——错一次锁一分钟，轮询不停就永远锁着，
    /// 用户手动输对密码也进不去（真机上表现为「尝试次数过多，请 53 秒后再试」）。
    session_auth_hold: HashMap<String, Instant>,
    /// 最近一次拉到的「所有电脑的会话」快照。
    ///
    /// 远程页里的抽屉只能由壳注入（页面拿不到别的机器地址，也收不到 Tauri 事件），
    /// 所以它们渲染时用的就是这份快照——注入那一刻的内容，不是实时流。
    sessions_snapshot: serde_json::Value,
    /// 每台机器最后一次接受的会话 patch 版本。旧帧重放不得回退快照。
    sessions_patch_rev: HashMap<String, u64>,
    /// 每台机器上一次成功读到的项目与会话。在线那轮写入，离线那轮回填并落盘，
    /// 重启后从 sessions-cache.json 读回——抽屉不再因为「这台连不上」而整块消失。
    session_cache: HashMap<String, CachedWorkspaces>,
    /// 最近一次拉到的「所有电脑的产物」快照。远程页抽屉由壳 eval 注入这份快照。
    artifacts_snapshot: serde_json::Value,
    /// 最近一次拉到的「所有电脑的积分」快照。只做聚合与差分，Kotlin 按机器 id 取自己的行。
    credits_snapshot: serde_json::Value,
    /// 产物首轮 loading 帧是否已发。只发一次，兜底轮询不得每 30 秒闪一次骨架。
    artifacts_loading_sent: bool,
    /// 积分首帧是否已发：有缓存先发缓存，没缓存才发 loading。只发一次。
    credits_loading_sent: bool,
    /// 最近一次取到的更新清单（原样保存在内存里）。
    ///
    /// 为什么要壳去取：远程页的注入立面没有 Tauri IPC，而更新清单服务器没有 CORS 头，
    /// 页面自己 fetch 会被浏览器挡掉。壳取到之后注进立面，「点版本号」就是纯本地判断。
    update_info: serde_json::Value,
    /// 桌面端 webview 池的最近使用顺序（label，越靠后越新），用于 LRU 淘汰。
    view_lru: Vec<String>,
    /// 分屏模式：按顺序横向平铺的页面 label。空 = 单屏（只露一个）。
    ///
    /// 单屏模型下 `hide_views` 会把别的全藏起来、`MAX_POCKET_VIEWS` 还会销毁超出上限的
    /// 页面；分屏要 N 台同时活着并各自占一块区域，所以这两条规则在分屏期间都必须让路。
    split: Vec<String>,
    /// N 格之间的 N-1 条边界，归一化到 0..1。窗口 resize 时按比例自动保形。
    split_edges: Vec<f64>,
    /// 抽屉点了「某台机器的某个会话」，但这台机器的页面还没加载完时的待办。
    ///
    /// 会话全览会一次新建多个格子，单条 `Option<(label,sid)>` 会被后一个覆盖，
    /// 所以按 webview label 排队；on_page_load 只消费自己那一格。全览格不用这张表：
    /// 它每次加载都按 label 回 `overview` 读自己的会话（见 `session_for_page_load`）。
    pending_sessions: HashMap<String, String>,
    /// 与 `pending_sessions` 同键：那条待办会话属于哪个工作区。
    /// 换电脑后页面是新载入的，工作区还没连接，直接 openSession 会报
    /// `sessions.retain: unknown session`——必须先 connectWorkspace。
    pending_workspaces: HashMap<String, String>,
    /// 会话全览模式：按行优先排列的格子。空 = 没在全览（与 st.split 互斥）。
    overview: Vec<OverviewCell>,
    /// 全览网格的列边界（0..1），窗口 resize 时按比例保形。
    overview_edges: Vec<f64>,
    /// 用户手动关掉的全览格 key；同步时这些格子不再被自动补回来。
    overview_closed: Vec<String>,
    /// 会话推流信号总线。AppState 只持有引用，线程间共享同一条总线。
    sessions_bus: Arc<SessionsBus>,
    /// 产物 SSE 推流信号总线（与 sessions_bus 同型，独立一条：产物帧不惊动会话聚合线程）。
    artifacts_bus: Arc<SessionsBus>,
    /// 积分聚合唤醒总线（积分没有 SSE，只用 bump_gen 在地址簿/网络变更时提前跑一轮）。
    credits_bus: Arc<SessionsBus>,
    /// 每次探测发起时领的单调序号（网络 I/O 前领，写回时按它仲裁新旧）。
    probe_seq_next: u64,
    /// 每台机器最近一次写回的探测序号；序号小的结果不能覆盖它。
    probe_seq: HashMap<String, u64>,
    /// 每台电脑各一条 Tailcat 隧道的上报状态，按 address 区分。
    /// Rust 只读，不自己起隧道（客户端是 Kotlin 库）。
    tailcat_states: Vec<line::TailcatState>,
    /// 本机稳定的 tailcat nodekey，由 Kotlin 经 shell.tailcatIdentity 上报。
    /// 探测到内网/公网通、且 tailcat 打开时，用它向电脑注册白名单换 tc 地址。
    tailcat_nodekey: String,
    /// 原生视图状态的全局单调代次。所有推事件与桥回包都带它，Kotlin 按它丢弃旧帧。
    /// 与 nav_seq 分工：nav_seq 管一次导航回合，view_gen 管所有视图数据的新旧。
    view_gen: u64,
    /// 已投递通知的 id → sessionId。点击通知时用 id 查回目标会话。
    notice_sessions: HashMap<i32, String>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            servers: Vec::new(),
            stage_bounds: None,
            drawer_open: true,
            shell_view: "session".to_string(),
            shell_modal: false,
            active: None,
            nav_target: None,
            nav_seq_next: 0,
            nav_acked_seq: 0,
            pending_seq: HashMap::new(),
            status: HashMap::new(),
            lan_capable: true,
            lan_capable_at: None,
            lan_fail_streak: 0,
            polling_paused: false,
            probe_mem: HashMap::new(),
            last_emitted: HashMap::new(),
            last_emitted_active: None,
            switch_state: HashMap::new(),
            net_changed_pending: false,
            net_rev: 0,
            session_auth_hold: HashMap::new(),
            sessions_snapshot: serde_json::json!({ "at": 0, "servers": [] }),
            sessions_patch_rev: HashMap::new(),
            session_cache: HashMap::new(),
            artifacts_snapshot: serde_json::json!({ "at": 0, "servers": [] }),
            credits_snapshot: serde_json::json!({ "at": 0, "servers": [] }),
            artifacts_loading_sent: false,
            credits_loading_sent: false,
            update_info: serde_json::Value::Null,
            view_lru: Vec::new(),
            split: Vec::new(),
            split_edges: Vec::new(),
            pending_sessions: HashMap::new(),
            pending_workspaces: HashMap::new(),
            overview: Vec::new(),
            overview_edges: Vec::new(),
            overview_closed: Vec::new(),
            sessions_bus: Arc::new(SessionsBus::new()),
            artifacts_bus: Arc::new(SessionsBus::new()),
            credits_bus: Arc::new(SessionsBus::new()),
            probe_seq_next: 0,
            probe_seq: HashMap::new(),
            tailcat_states: Vec::new(),
            tailcat_nodekey: String::new(),
            view_gen: 0,
            notice_sessions: HashMap::new(),
        }
    }
}

pub(crate) type Shared = Arc<Mutex<AppState>>;

/// 写入唯一的 NavTarget 权威。一次调用里同步三处派生状态，杜绝「active 写了、
/// 端口还没注册 / pending 还是旧 seq」这种半更新状态。
///
/// 返回分配到的 seq；调用方推给 Kotlin 的事件、页面待办都带同一个 seq。
pub(crate) fn set_nav_target(
    shared: &Shared,
    server_id: String,
    session_id: String,
    workspace: String,
    channel: String,
    relay_port: u16,
    url: String,
) -> u64 {
    let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
    st.nav_seq_next = st.nav_seq_next.wrapping_add(1);
    let seq = st.nav_seq_next;
    // 产物 GET / SSE 的缓存 key 是 (session, 线路 base)：会话、机器、线路任一真变了才 bump，
    // 让订阅按新 gen 重连、右栏快照缓存重建。同机同会话同线再导航（重连、503 回切）
    // 保持订阅不动，省掉逐机串行重拉产物和右栏空窗。
    // relay_port 只改页面地址与中继转发目标，不进 artifacts_url 的 base，不参与比较。
    let identity_changed = match &st.nav_target {
        Some(prev) => {
            prev.session_id != session_id
                || prev.server_id != server_id
                || prev.channel != channel
        }
        None => !session_id.is_empty(),
    };
    st.nav_target = Some(NavTarget {
        seq,
        server_id: server_id.clone(),
        session_id: session_id.clone(),
        workspace: workspace.clone(),
        channel: channel.clone(),
        relay_port,
        url: url.clone(),
    });
    if identity_changed {
        st.artifacts_bus.bump_gen();
        st.view_gen = st.view_gen.saturating_add(1);
        let gen = st.view_gen;
        drop(st);
        // 只推独立原子快照，不持 shared 锁。桥出口读它，避免与长 I/O 争锁。
        native_bridge::publish_bridge_identity(gen, server_id.clone(), session_id.clone());
        st = shared.lock().unwrap_or_else(|e| e.into_inner());
    }
    // 派生 1：active 缓存。保留它只是为了顶栏/抽屉显示，写权只在 NavTarget。
    st.active = Some((server_id.clone(), channel));
    // 派生 2：注册这台机器的中继端口，页面首请求就不会绕过中继。
    if relay_port > 0 {
        drop(st);
        remember_relay_port(&server_id, relay_port);
    }
    seq
}

/// 页面已在内存（桌面）或就在同一台机器（手机）的快路径专用：没有 connect_to，
/// 点开会话后也要写导航权威，否则产物 / SSE 订阅仍挂在上一台电脑的会话上。
pub(crate) fn sync_nav_target_for_injected_session(
    shared: &Shared,
    id: &str,
    session_id: &str,
    workspace: &str,
    channel: &str,
) -> u64 {
    // 快路径不导航，页面地址沿用当前权威。机器或线路对不上时给空串，
    // 绝不把旧机器的 URL 记成新会话的地址。
    let url = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        st.nav_target
            .as_ref()
            .filter(|t| t.server_id == id && t.channel == channel)
            .map(|t| t.url.clone())
            .unwrap_or_default()
    };
    set_nav_target(
        shared,
        id.to_string(),
        session_id.to_string(),
        workspace.to_string(),
        channel.to_string(),
        relay_port_for(id),
        url,
    )
}

/// 当前视图代次。桥回包与推事件都读它，让 Kotlin 能丢弃旧帧。
pub(crate) fn view_gen_of(shared: &Shared) -> u64 {
    shared
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .view_gen
}

/// Kotlin 把中继目标落地后回执。只接受 >= 当前值的 seq，避免旧事件迟到把序号倒退。
pub(crate) fn note_nav_ack(shared: &Shared, seq: u64) {
    let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
    if seq >= st.nav_acked_seq {
        st.nav_acked_seq = seq;
    }
}

/// NavTarget 的结构化快照，给 shell.navState 验证钩子与事件下发共用。
///
/// `consistent` 表示派生状态是否都和权威对齐：任何一个派生写漏了，都能在 adb
/// dump 里一眼看到，而不是靠真机白屏去猜。
pub(crate) fn nav_state_payload(shared: &Shared, view_mode: &str) -> serde_json::Value {
    let st = shared.lock().unwrap_or_else(|e| e.into_inner());
    let authority = st.nav_target.as_ref().map(|t| {
        // 和 nav 事件共用同一份 ViewState 投影，验证钩子看到的就是订阅者收到的。
        let vs = view_state::build_view_state(
            t.seq, &t.server_id, &t.session_id, view_mode, &t.url,
        );
        let mut obj = vs.to_json().as_object().unwrap().clone();
        obj.insert("workspace".into(), serde_json::json!(t.workspace));
        obj.insert("channel".into(), serde_json::json!(t.channel));
        obj.insert("relayPort".into(), serde_json::json!(t.relay_port));
        serde_json::Value::Object(obj)
    });
    let (seq, target_server, target_channel, target_port) = match &st.nav_target {
        Some(t) => (Some(t.seq), Some(t.server_id.as_str()), Some(t.channel.as_str()), t.relay_port),
        None => (None, None, None, 0),
    };
    let active_matches = match (&st.active, target_server, target_channel) {
        (Some((aid, ch)), Some(ts), Some(tc)) => aid == ts && ch == tc,
        (None, None, None) => true,
        _ => false,
    };
    let pending: serde_json::Map<String, serde_json::Value> = st.pending_seq.iter()
        .map(|(k, v)| (k.clone(), serde_json::json!(v)))
        .collect();
    // 派生状态的中继目标由权威算出，和 status 事件用同一个 relay_target，
    // adb dump 里 authority 与 lineRelay 对不上就是「权威写了、派生没跟上」。
    let line_relay = crate::native_bridge::relay_target(&st.servers, &st.status, st.active.as_ref());
    // 显式就绪信号：Null 同时可能是「还没落账」或「线路没配好」，调用方无法区分。
    // relayReady 只说「转发目标已落地」，让冷启动就绪门问一份权威就够。
    let relay_ready = !line_relay.is_null();
    let consistent = active_matches && (seq.is_none() || relay_ready);
    serde_json::json!({
        "authority": authority,
        "active": st.active,
        "seq": seq,
        "relayPort": target_port,
        "relayReady": relay_ready,
        "lineRelay": line_relay,
        "ackedSeq": st.nav_acked_seq,
        "pending": pending,
        "consistent": consistent,
    })
}

/// 全览格子在 pending map / 关闭黑名单里的统一 key：就是它的 webview label。
fn pending_key(cell: &OverviewCell) -> String {
    overview_label(&cell.server_id, &cell.channel, &cell.session_id)
}

/// 页面加载完成后取走这一格自己的待办；取完即删，别的格不受影响。
fn take_pending(st: &mut AppState, label: &str) -> Option<String> {
    st.pending_workspaces.remove(label);
    st.pending_sessions.remove(label)
}

/// 看一眼待办会话属于哪个工作区（不消费，供 `session_for_page_load` 的调用点配用）。
fn peek_pending_workspace<'a>(st: &'a AppState, label: &str) -> &'a str {
    st.pending_workspaces.get(label).map(|s| s.as_str()).unwrap_or("")
}

/// 一次页面加载该补跳到哪条会话。
///
/// 全览格与抽屉的单次待办不同：入口 URL 先落一张握手过渡页（meta refresh），
/// 真正的 DSH 应用页是后续加载，两跳都会触发 on_page_load。全览格若把会话
/// 当成一次性待办，第一跳就把 id 消费掉、脚本打在没有会话列表的过渡页上，
/// 第二跳起每格都回落到默认会话；所以全览期间按 label 回到 `overview` 表
/// 里读自己的那条（不删除），退出/关闭全览后自然不再补跳。普通机器页仍走
/// [`take_pending`] 的一次性语义。
fn session_for_page_load(st: &mut AppState, label: &str) -> Option<String> {
    if is_overview_label(label) {
        return st
            .overview
            .iter()
            .find(|c| pending_key(c) == label)
            .map(|c| c.session_id.clone());
    }
    // 乱序 guard：手机上这个 label 恒为 "main"，连续点两台电脑的会话时后一个会
    // 覆盖前一个的 pending。旧页面那一次加载回合迟到这里，不能把新点击的待办
    // 偷走——只有待办写入时的 seq 仍等于当前 NavTarget.seq 才消费。
    if let (Some(registered), Some(target)) = (st.pending_seq.get(label), &st.nav_target) {
        if *registered != target.seq {
            st.pending_sessions.remove(label);
            st.pending_workspaces.remove(label);
            return None;
        }
    }
    take_pending(st, label)
}

/// 布局退出键的目标解析。label 必须属于当前生效的分屏 / 全览表，
/// 页面自己伪造的 label 一律拒绝（铁律 10：不新增免认证入口）。
/// 返回 (机器 id, 线路, 会话 id, 工作区)。会话优先取点击时从页面读到的 sid；
/// 全览格没带 sid 时回退该格注册时的会话。
#[cfg(desktop)]
fn resolve_grid_exit_target(
    st: &AppState,
    label: &str,
    session: Option<&str>,
) -> Option<(String, String, String, String)> {
    let ws = st.pending_workspaces.get(label).cloned().unwrap_or_default();
    if is_overview_label(label) {
        let cell = st.overview.iter().find(|c| pending_key(c) == label)?;
        let sid = session
            .filter(|s| !s.is_empty())
            .unwrap_or(&cell.session_id)
            .to_string();
        if sid.is_empty() {
            return None;
        }
        return Some((cell.server_id.clone(), cell.channel.clone(), sid, ws));
    }
    if !st.split.iter().any(|l| l == label) {
        return None;
    }
    let (id, ch) = parse_view_label(label)?;
    let sid = session.filter(|s| !s.is_empty())?.to_string();
    Some((id, ch, sid, ws))
}

/// 广播线路状态——但只在**真的变了**的时候。
///
/// 改前是 4 处各自 `let payload = status.clone(); app.emit(...)` 无条件全量推：
/// 后台每 10 秒一次，一天 8640 次；每次前端都 `statusMap = payload; render()`，
/// 而 render 里是 `list.replaceChildren()` 整表重建，等于一天 8640 次全列表 reflow。
/// 绝大多数轮的探测结果和上一轮完全一样，这些广播纯属白推。
///
/// 判断用的是整份 HashMap 的 PartialEq：延迟数字变了也算变（用户看得到），
/// 只是 `ms` 抖动 1ms 那种也会推一次——这可以接受，因为真实抖动不会每轮都发生。
/// 界面上的「当前线路延时」取哪个数。
///
/// 取纯链路（只量 TCP 握手）。完整请求含 TLS、中转排队、宿主处理，
/// 一轮抖动就能到几百毫秒，画在抽屉里会让人以为网络坏了。量不到纯链路
/// （回环地址不量）时退回完整请求，宁可给个偏大的数，也别写 0。
pub(crate) fn visible_ms(full_ms: u64, conn_ms: Option<u64>) -> u64 {
    conn_ms.filter(|ms| *ms > 0).unwrap_or(full_ms)
}

pub(crate) fn emit_status_if_changed(app: &AppHandle, shared: &Shared) {
    let _ = &app;
    let (payload, changed) = {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        let active_changed = st.active != st.last_emitted_active;
        if st.status == st.last_emitted && !active_changed {
            (None, false)
        } else {
            let payload = st.status.clone();
            st.last_emitted = payload.clone();
            st.last_emitted_active = st.active.clone();
            (Some(payload), true)
        }
    };
    if changed {
        if let Some(payload) = payload {
            // 原生顶栏与桌面页面分别收一份同快照：原生用 servers[] 形状，
            // 桌面旧前端仍按 statusMap[id] 读，两份由同一份状态生成。
            native_bridge::push_status(shared);
            shell_api::shell_emit(crate::shell_config::event::KIND_STATUS, &serde_json::to_value(&payload).unwrap_or(serde_json::Value::Null));
        }
    }
}

/// 打开会话的进度：原生进度层按 stage 逐条显示。
///
/// 两条通道都要发。网页侧那条（`pocket://progress`）给还在本地列表页的旧路径用；
/// 原生那条（`openProgress`）给进度层用——跨机器切会话要导航，导航一走本地页的 JS
/// 就没了，只有 JNI 这条路能一直把后半程报到 Kotlin。
pub(crate) fn report_open_progress(app: &AppHandle, stage: &str, text: impl Into<String>) {
    let _ = &app;
    let text = text.into();
    let payload = serde_json::json!({ "stage": stage, "text": text });
    shell_api::shell_emit(crate::shell_config::event::KIND_OPENPROGRESS, &payload);
    shell_api::shell_emit(crate::shell_config::event::KIND_POCKET___PROGRESS, &payload);
}

fn store_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| generated::i18n::t("没有配置目录：{e}", &[("e", &e.to_string())]))?;
    std::fs::create_dir_all(&dir).map_err(|e| generated::i18n::t("建目录失败：{e}", &[("e", &e.to_string())]))?;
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
    std::fs::write(&p, body).map_err(|e| generated::i18n::t("写地址簿失败：{e}", &[("e", &e.to_string())]))?;
    // 里面是访问密码：仅本用户可读
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/// 视图模式的唯一合法取值。native=本地页渲染聊天正文，web=WebView 打开远程整页。
///
/// 存成字符串而非 enum：老 settings.json 没有这个字段，serde 缺字段走 default；
/// 手改坏的值在读写两端都用同一个函数归一，不让 App 停在半截状态。
pub(crate) fn normalize_view_mode(s: &str) -> String {
    match s {
        "native" | "web" => s.to_string(),
        _ => "web".to_string(),
    }
}

/// 界面语言只收 zh/en/ja/ko/ru。老配置与手改脏值一律回落 zh，
/// 与 generated::i18n 的回退口径保持一致。
pub(crate) fn normalize_language(s: &str) -> String {
    if generated::i18n::LANGS.contains(&s) {
        s.to_string()
    } else {
        "zh".to_string()
    }
}

/// 线路显示名。非法线路 id 回退到「线路」，命名也走 i18n。
fn line_label(id: Option<line::LineId>) -> String {
    id.map_or_else(|| generated::i18n::t("线路", &[]), |l| l.label())
}

/// App 自身的小开关，单独一个文件：和地址簿分开，避免改开关时把密码写坏。
///
/// themeColor / notifyPrefs 是 A 类跨端偏好：从各端本地存储迁到这份 settings.json。
/// schemaVersion 门控迁移：老配置无此字段按 0 处理，缺字段由 serde default 兜底。
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Settings {
    /// 迁移版本门控。0 = 各端本地存储；1 = Rust settings 权威。
    schema_version: u32,
    /// 视图模式：'native' 本地聊天 / 'web' 远程整页。缺省 web。
    view_mode: String,
    /// 界面语言：zh/en/ja/ko/ru。缺省 zh，老配置缺字段回落中文。
    language: String,
    /// 主题色：归一后的 #RRGGBB；空串表示未设置，各端回退到默认陶土色。
    theme_color: String,
    /// 通知偏好。总开关与五类事件的缺省跟 Android NotifyPrefs 旧值一致：全开。
    notify_prefs: NotifyPrefs,
}

/// 五类通知事件与 Android NotifyPrefs.KINDS / 插件 NOTIFY_KINDS 顺序一致。
pub(crate) const NOTIFY_KINDS: [&str; 5] = ["ask", "plan", "approval", "done", "error"];

/// 一条从插件通知队列收到的事件。字段与插件 lib/notify.mjs 的 item 同源。
/// 通知是否弹由 App 本地偏好决定；插件端不再有任何通知开关。
#[derive(Clone, Debug, serde::Deserialize, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct IncomingNotice {
    pub(crate) seq: i64,
    pub(crate) kind: String,
    pub(crate) title: String,
    pub(crate) body: String,
    #[serde(default)]
    pub(crate) session_id: String,
}

/// App 本地通知偏好过滤：总开关关掉或该类关掉都返回 false。
/// 未知 kind 按「不通知」处理：插件加新类型时，不能让 App 弹未配置的渠道。
pub(crate) fn notice_allowed(prefs: &NotifyPrefs, item: &IncomingNotice) -> bool {
    if !prefs.enabled {
        return false;
    }
    if !NOTIFY_KINDS.contains(&item.kind.as_str()) {
        return false;
    }
    prefs.kinds.get(&item.kind).copied().unwrap_or(true)
}

/// 通知点击事件携带的定位信息。on_action 回调在后台线程，只解析出必要字段。
#[derive(Clone, Debug, serde::Deserialize, PartialEq, Eq)]
pub(crate) struct NoticeClick {
    pub(crate) seq: i64,
    pub(crate) session_id: String,
}

/// 从 Tauri notification 的 ActionPerformed 里取通知 id 与 sessionId。
/// 我们把 seq 写进 notification id，点击时用 HashMap 查回 sessionId。
pub(crate) fn notice_click_of(id: Option<i32>, sessions: &std::collections::HashMap<i32, String>) -> Option<NoticeClick> {
    let id = id?;
    let session_id = sessions.get(&id)?.clone();
    if session_id.is_empty() {
        return None;
    }
    Some(NoticeClick { seq: id as i64, session_id })
}

/// 点击通知后要打开哪台机器。优先 nav_target，其次会话快照，最后本地缓存。
pub(crate) fn notice_target_server(st: &AppState, session_id: &str) -> Option<String> {
    live_owner_ids(st, session_id).into_iter().next()
}

/// 从 SSE data 行解析一条通知。ping / 非法 JSON / 缺字段都返回 None。
pub(crate) fn parse_notice_frame(data: &str) -> Option<IncomingNotice> {
    let value: serde_json::Value = serde_json::from_str(data).ok()?;
    if !value.is_object() {
        return None;
    }
    let seq = value.get("seq")?.as_i64()?;
    let kind = value.get("kind")?.as_str()?.to_string();
    let title = value.get("title")?.as_str()?.to_string();
    let body = value.get("body")?.as_str()?.to_string();
    let session_id = value.get("sessionId").and_then(|v| v.as_str()).unwrap_or("").to_string();
    Some(IncomingNotice { seq, kind, title, body, session_id })
}

/// 通知端点常量。与插件 lib/notify.mjs 的 NOTIFY_PATH 同值，守卫测试盯着。
pub(crate) const NOTIFY_PATH: &str = "/__dsh-pocket/notify";

/// 通知流客户端：轮询一台机器的通知队列。App 用自己的身份弹通知，
/// 插件不再发 osascript —— macOS 会把那种通知归属到脚本编辑器。
#[cfg(desktop)]
fn notice_stream_url(base: &str, pin: &str, since: i64) -> String {
    format!(
        "{}{}?token={}&since={}",
        base.trim_end_matches('/'),
        NOTIFY_PATH,
        urlencode(pin.trim()),
        since
    )
}

/// 过滤 + 投递一条通知。返回是否真的弹了。
#[cfg(desktop)]
fn post_notice(app: &AppHandle, shared: &Shared, item: IncomingNotice) -> bool {
    let allowed = notice_allowed(&load_settings(app).notify_prefs, &item);
    if !allowed {
        return false;
    }
    let id = item.seq.clamp(i32::MIN as i64, i32::MAX as i64) as i32;
    {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        st.notice_sessions.insert(id, item.session_id.clone());
    }
    use tauri_plugin_notification::NotificationExt;
    if let Err(err) = app
        .notification()
        .builder()
        .id(id)
        .title(&item.title)
        .body(&item.body)
        .show()
    {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        st.notice_sessions.remove(&id);
        native_log::log(format!("notice show failed: {err}"));
        return false;
    }
    true
}

/// 点击通知：激活主窗 → 找到会话所属机器 → 打开该会话。
#[cfg(desktop)]
fn handle_notice_click(app: &AppHandle, shared: &Shared, performed: &tauri_plugin_notification::ActionPerformed) {
    if performed.action_id() != "tap" {
        return;
    }
    let id = performed.notification().map(|n| n.id());
    let click = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        notice_click_of(id, &st.notice_sessions)
    };
    let Some(click) = click else { return };
    let server = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        notice_target_server(&st, &click.session_id)
    };
    let Some(server) = server else { return };
    // 点击回调在后台线程：先激活主窗，再走与页面点击相同的 open_session_inner。
    if let Some(w) = app.get_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
    }
    if let Err(err) = open_session_inner(app, shared, &server, &click.session_id, "") {
        native_log::log(format!("notice click open session failed: {err}"));
    }
}

/// 通知流读超时（秒）。插件每 20 秒发一次 : ping，读超时要大于它。
const NOTICE_STREAM_READ_SECS: u64 = 30;
/// 通知流断线退避（秒）。
const NOTICE_STREAM_RETRY_SECS: u64 = 5;

/// 一台机器一条通知 SSE 长连接。解析每帧 → 过滤 → 由 App 投递。
#[cfg(desktop)]
fn stream_notice(app: &AppHandle, shared: &Shared, base: &str, pin: &str) -> StreamOutcome {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(SESSIONS_STREAM_CONNECT_SECS))
        .timeout_read(Duration::from_secs(NOTICE_STREAM_READ_SECS))
        .redirects(0)
        .build();
    let res = match app_tagged(agent.get(&notice_stream_url(base, pin, 0)))
        .set("accept", "text/event-stream")
        .call()
    {
        Ok(res) => res,
        Err(ureq::Error::Status(404, _)) => return StreamOutcome::Unsupported,
        Err(_) => return StreamOutcome::Broken,
    };
    let mut reader = res.into_reader();
    let mut buf = [0u8; 4096];
    let mut pending = String::new();
    loop {
        if shared.lock().unwrap_or_else(|e| e.into_inner()).polling_paused {
            return StreamOutcome::Stop;
        }
        let n = match reader.read(&mut buf) {
            Ok(0) => return StreamOutcome::Broken,
            Ok(n) => n,
            Err(e) if matches!(e.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock) => continue,
            Err(_) => return StreamOutcome::Broken,
        };
        pending.push_str(&String::from_utf8_lossy(&buf[..n]));
        // SSE 事件按空行分隔。逐个 data: 行解析。
        while let Some(pos) = pending.find("\n\n") {
            let block: String = pending.drain(..pos + 2).collect();
            for line in block.lines() {
                if let Some(data) = line.strip_prefix("data:") {
                    if let Some(item) = parse_notice_frame(data.trim()) {
                        post_notice(app, shared, item);
                    }
                }
            }
        }
    }
}

/// 订阅线程池：按地址簿给每台机器起一条通知长连接。
#[cfg(desktop)]
fn spawn_notice_subscribers(app: AppHandle, shared: Shared) {
    std::thread::spawn(move || {
        let mut spawned: HashMap<String, u64> = HashMap::new();
        loop {
            if shared.lock().unwrap_or_else(|e| e.into_inner()).polling_paused {
                spawned.clear();
                std::thread::sleep(Duration::from_secs(SESSIONS_SUB_IDLE_SECS));
                continue;
            }
            let targets = sessions_targets(&shared);
            let gen = shared.lock().unwrap_or_else(|e| e.into_inner()).sessions_bus.gen();
            let mut live = Vec::new();
            for (id, base, pin) in targets {
                live.push(id.clone());
                if spawned.get(&id) == Some(&gen) {
                    continue;
                }
                let a = app.clone();
                let s = shared.clone();
                std::thread::spawn(move || loop {
                    match stream_notice(&a, &s, &base, &pin) {
                        StreamOutcome::Stop => return,
                        StreamOutcome::Unsupported => {
                            std::thread::sleep(Duration::from_secs(SESSIONS_STREAM_OLD_PLUGIN_RETRY_SECS));
                        }
                        StreamOutcome::Broken => {
                            std::thread::sleep(Duration::from_secs(NOTICE_STREAM_RETRY_SECS));
                        }
                    }
                });
                spawned.insert(id, gen);
            }
            spawned.retain(|id, _| live.contains(id));
            std::thread::sleep(Duration::from_secs(SESSIONS_SUB_IDLE_SECS));
        }
    });
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct NotifyPrefs {
    enabled: bool,
    kinds: HashMap<String, bool>,
}

impl Default for NotifyPrefs {
    fn default() -> Self {
        Self {
            enabled: true,
            kinds: NOTIFY_KINDS.iter().map(|k| (k.to_string(), true)).collect(),
        }
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            schema_version: 0,
            view_mode: "web".to_string(),
            language: "zh".to_string(),
            theme_color: String::new(),
            notify_prefs: NotifyPrefs::default(),
        }
    }
}

/// 主题色只收 hex。短色值扩成 #RRGGBB 大写；非法值回空串（未设置）。
pub(crate) fn normalize_theme_color(s: &str) -> String {
    let raw = s.trim().trim_start_matches('#');
    let expanded = match raw.len() {
        3 => raw.bytes().flat_map(|b| [b, b]).map(char::from).collect::<String>(),
        6 => raw.to_string(),
        _ => return String::new(),
    };
    if !expanded.bytes().all(|b| b.is_ascii_hexdigit()) {
        return String::new();
    }
    format!("#{}", expanded.to_ascii_uppercase())
}

impl Settings {
    /// 单一归一入口。读写两端都走这里，磁盘上的脏值不会流到下游。
    fn normalize(&mut self) {
        self.view_mode = normalize_view_mode(&self.view_mode);
        self.language = normalize_language(&self.language);
        self.theme_color = normalize_theme_color(&self.theme_color);
        let mut kinds: HashMap<String, bool> = NOTIFY_KINDS
            .iter()
            .map(|k| (k.to_string(), self.notify_prefs.kinds.get(*k).copied().unwrap_or(true)))
            .collect();
        // 未知 kind 一律剔除：清单是五类固定集合，不把脏键写回磁盘。
        for (k, v) in &self.notify_prefs.kinds {
            if let Some(slot) = kinds.get_mut(k) {
                *slot = *v;
            }
        }
        self.notify_prefs.kinds = kinds;
    }
}

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let mut p = store_path(app)?;
    p.set_file_name("settings.json");
    Ok(p)
}

fn load_settings(app: &AppHandle) -> Settings {
    let Ok(p) = settings_path(app) else { return Settings::default() };
    let Ok(raw) = std::fs::read_to_string(&p) else { return Settings::default() };
    let mut s = serde_json::from_str::<Settings>(&raw).unwrap_or_default();
    // 磁盘上的坏值（手改、旧版本残留）在这里归一，别让下游拿到第三种状态。
    s.normalize();
    s
}

/// 探测系统语言标签。桌面从环境变量读（macOS/Linux 的 LANG/LC_ALL，Windows 的
/// LANG/USERLANGUAGE），Android 由 Kotlin 侧上报到 settings，不在 Rust 侧猜。
pub(crate) fn system_lang_tag() -> Option<String> {
    for key in ["LANGUAGE", "LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(v) = std::env::var(key) {
            let tag = v.split('.').next().unwrap_or(&v).replace('_', "-");
            if !tag.is_empty() && tag != "C" && tag != "POSIX" {
                return Some(tag);
            }
        }
    }
    None
}

/// 首次启动（settings.json 不存在）用系统语言种子；之后一律尊重磁盘权威。
/// 系统语言不支持时由 generated::i18n 的回退口径落到 zh。
fn seed_language_from_system(app: &AppHandle) {
    let Ok(p) = settings_path(app) else { return };
    if p.exists() {
        let mut settings = load_settings(app);
        generated::i18n::set_lang(&settings.language);
        return;
    }
    let mut settings = Settings::default();
    if let Some(tag) = system_lang_tag() {
        if let Some(lang) = generated::i18n::from_system_lang(&tag) {
            settings.language = lang;
        }
    }
    let _ = write_settings(app, &settings);
    generated::i18n::set_lang(&settings.language);
}

/// 写盘真身：临时文件写满后收紧权限再 rename，任何中断都不会留下半截 settings.json。
/// 路径参数独立，便于 tests.rs 直接钉住原子替换行为。
fn write_settings_at(target: &PathBuf, settings: &Settings) -> Result<(), String> {
    let body = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    let mut tmp = target.clone();
    let suffix = format!("tmp{}", std::process::id());
    tmp.set_extension(suffix);
    std::fs::write(&tmp, body).map_err(|e| generated::i18n::t("写设置临时文件失败：{e}", &[("e", &e.to_string())]))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp, target).map_err(|e| generated::i18n::t("替换设置文件失败：{e}", &[("e", &e.to_string())]))?;
    Ok(())
}

fn write_settings(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let p = settings_path(app)?;
    write_settings_at(&p, settings)
}

fn new_id() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("s{nanos:x}")
}

/// 探一个入口是否活着。访问密码错了也算「线路通」——连通性与鉴权分开判断，
/// 密码错时应当让用户看到登录页并改密码，而不是被当成离线反复切换。
/// 探测失败时给出人话原因：用户看到的「不通」必须能指导下一步动作。
fn why_failed(err: &ureq::Error, timeout_ms: u64) -> String {
    match err {
        ureq::Error::Status(code, _) => format!("HTTP {code}"),
        ureq::Error::Transport(t) => {
            let raw = t.to_string();
            let low = raw.to_ascii_lowercase();
            if low.contains("timed out") || low.contains("timeout") {
                generated::i18n::t("超时（{ms}ms 没响应）", &[("ms", &timeout_ms.to_string())])
            } else if low.contains("refused") {
                generated::i18n::t("拒绝连接（服务没在这台机器上跑）", &[])
            } else if low.contains("dns") || low.contains("resolve") || low.contains("name or service") {
                generated::i18n::t("域名解析失败", &[])
            } else if low.contains("unreachable") || low.contains("no route") {
                generated::i18n::t("网络不可达（多半不在同一个 Wi-Fi）", &[])
            } else if low.contains("certificate") || low.contains("tls") || low.contains("ssl") {
                generated::i18n::t("证书错误", &[])
            } else if low.contains("connection reset") || low.contains("closed") {
                generated::i18n::t("连接被中断", &[])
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
        return generated::i18n::t("中转通了，但电脑端「公网访问」没开", &[]);
    }
    format!("HTTP {code}")
}

/// 取数（会话/产物/积分）的 ureq 错误翻译：状态码原样回传，5xx 的正文带人话时用正文。
/// ureq 默认把 4xx/5xx 当 Err(Status) 返回，`.call()?` 会提前短路，
/// 所以 401/404/429/503 都到不了下面的 `if code >= 400` 分支，必须在这里翻译。
/// 4xx 尤其不能压成 0：调用方靠 401/403/429 进密码冷却、靠 404 提示插件版本旧。
/// 连通性判定（密码错也算线路通）仍在 `probe_detail` / `pin_valid`，这里只管取数。
fn fetch_call_error(err: ureq::Error, timeout_ms: u64) -> (u16, String) {
    match err {
        ureq::Error::Status(code, resp) if code >= 500 => (code, bad_status_note(code, resp)),
        ureq::Error::Status(code, _) => (code, format!("HTTP {code}")),
        other => (0, why_failed(&other, timeout_ms)),
    }
}

/// 进程级复用的 HTTP agent：ureq 的 Agent 内部带连接池，同一台电脑的重复探测会复用
/// 同一条 TCP+TLS 连接。
///
/// 改之前每次探测都 `AgentBuilder::new()…build()`，等于每次都从零握手：一条公网线
/// 8640 次/天，光握手开销就 26–52 MB/天；蜂窝网络下每次还要多付 2 个 RTT（200–400 ms）。
fn probe_agent_lan() -> &'static ureq::Agent {
    static AGENT: std::sync::OnceLock<ureq::Agent> = std::sync::OnceLock::new();
    AGENT.get_or_init(|| build_probe_agent(PROBE_TIMEOUT_LAN_MS))
}

fn probe_agent_wan() -> &'static ureq::Agent {
    static AGENT: std::sync::OnceLock<ureq::Agent> = std::sync::OnceLock::new();
    AGENT.get_or_init(|| build_probe_agent(PROBE_TIMEOUT_WAN_MS))
}

/// App 自发的请求都带 `x-dsh-pocket-app`：只标明「这条请求来自 App」，不改变鉴权结论。
///
/// `lib/proxy.mjs` 不读这个头：该头可伪造，拿它豁免 `?token=` 限速等于给穷举开
/// 旁路。PIN 过期时 App 靠 401 进 `session_auth_hold` 冷却，不靠这个头。
fn app_tagged(request: ureq::Request) -> ureq::Request {
    request.set("x-dsh-pocket-app", env!("CARGO_PKG_VERSION"))
}

fn build_probe_agent(timeout_ms: u64) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout(Duration::from_millis(timeout_ms))
        .redirects(0)
        .build()
}

/// 这个目标是不是「局域网/本机」？决定用哪一档探测超时。
///
/// 判据保守：loopback / 私有网段 / 链路本地 / `.local` `.lan`，以及不带点的单段
/// 主机名（`mymac` 这种只能靠 mDNS/NetBIOS 解析）。判错只影响超时长短，不影响
/// 「通不通」的结论——所以宁可判得简单。
fn is_lan_base(base: &str) -> bool {
    let rest = base.split("://").nth(1).unwrap_or(base);
    let hostport = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = if let Some(end) = hostport.find(']') {
        // IPv6 字面量：[fe80::1]:3081
        &hostport[1..end.max(1)]
    } else {
        hostport.split(':').next().unwrap_or("")
    };
    if host.is_empty() {
        return true;
    }
    if host.eq_ignore_ascii_case("localhost") || host.ends_with(".local") || host.ends_with(".lan") {
        return true;
    }
    match host.parse::<std::net::IpAddr>() {
        Ok(ip) => ip_is_private(ip),
        Err(_) => !host.contains('.'),
    }
}

fn ip_is_private(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => v4.is_private() || v4.is_loopback() || v4.is_link_local(),
        std::net::IpAddr::V6(v6) => {
            v6.is_loopback()
                || (v6.segments()[0] & 0xfe00) == 0xfc00 // fc00::/7 ULA
                || (v6.segments()[0] & 0xffc0) == 0xfe80 // fe80::/10 链路本地
        }
    }
}

/// 按目标选 agent：内网短超时、公网长超时。
fn probe_agent_for(base: &str) -> &'static ureq::Agent {
    if is_lan_base(base) {
        probe_agent_lan()
    } else {
        probe_agent_wan()
    }
}

/// 按超时取进程级 agent。只有两档（内网 / 公网），多出来的值落到公网那档再建一个。
fn agent_for_timeout(timeout_ms: u64) -> &'static ureq::Agent {
    if timeout_ms <= PROBE_TIMEOUT_LAN_MS {
        probe_agent_lan()
    } else {
        probe_agent_wan()
    }
}

fn probe_timeout_for(base: &str) -> u64 {
    if is_lan_base(base) {
        PROBE_TIMEOUT_LAN_MS
    } else {
        PROBE_TIMEOUT_WAN_MS
    }
}

/// 从入口地址里拆出 (主机, 端口)。端口按协议取默认值：https 443、http 80。
///
/// 只做够用的事：接受 `scheme://host:port/path`，裸主机名按 http 处理。
/// 拆不出来返回 None——量不到纯链路延时，面板就写「—」，不猜。
fn host_port_of(base: &str) -> Option<(String, u16)> {
    let trimmed = base.trim();
    if trimmed.is_empty() {
        return None;
    }
    let (scheme, rest) = match trimmed.split_once("://") {
        Some((s, r)) => (s.to_ascii_lowercase(), r),
        None => ("http".to_string(), trimmed),
    };
    let hostport = rest.split(['/', '?', '#']).next().unwrap_or("");
    if hostport.is_empty() {
        return None;
    }
    let default_port = if scheme == "https" { 443 } else { 80 };
    // 带方括号的 IPv6 字面量：[fe80::1]:3081
    if let Some(end) = hostport.find(']') {
        let host = hostport[1..end].to_string();
        let port = hostport[end + 1..]
            .strip_prefix(':')
            .and_then(|p| p.parse::<u16>().ok())
            .unwrap_or(default_port);
        return (!host.is_empty()).then_some((host, port));
    }
    match hostport.rsplit_once(':') {
        Some((host, port)) => match port.parse::<u16>() {
            Ok(p) => (!host.is_empty()).then_some((host.to_string(), p)),
            Err(_) => None,
        },
        None => Some((hostport.to_string(), default_port)),
    }
}

/// 有上界的域名解析。
///
/// `to_socket_addrs` 自己没有超时：系统解析器在断网、DNS 服务器不可达、或上游只丢包
/// 不回时会一路挂下去。这里把解析丢进线程，用通道等一个上界——超时就返回 None，
/// 线程让它自己跑完（一次探测最多漏一个，跑完即回收，不会累积）。
///
/// IP 字面量直接返回，不走线程：`127.0.0.1`、`192.168.1.9` 这种不该付线程开销。
pub(crate) fn resolve_bounded(host: &str, port: u16, timeout_ms: u64) -> Option<Vec<std::net::SocketAddr>> {
    if let Ok(ip) = host.parse::<std::net::IpAddr>() {
        return Some(vec![std::net::SocketAddr::new(ip, port)]);
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let target = host.to_string();
    std::thread::spawn(move || {
        let addrs: Vec<std::net::SocketAddr> = (target.as_str(), port)
            .to_socket_addrs()
            .map(|iter| iter.collect())
            .unwrap_or_default();
        let _ = tx.send(addrs);
    });
    match rx.recv_timeout(Duration::from_millis(timeout_ms)) {
        Ok(addrs) if !addrs.is_empty() => Some(addrs),
        _ => None,
    }
}

/// 纯链路延时：DNS 解析在计时前做完，只量 TCP 握手（SYN → SYN/ACK）那一圈。
///
/// 数按毫秒向上取整：低于 1 ms 一律记 1，免得面板上出现 `0 ms` 这种读起来像
/// 「没用时间」的读数。连上立刻关，不发 HTTP、不做 TLS——那两样属于完整请求，
/// 由 `probe_detail` 单独给数。
pub fn tcp_connect_ms(base: &str) -> Option<u64> {
    let (host, port) = host_port_of(base)?;
    let addr = *resolve_bounded(&host, port, PROBE_TIMEOUT_DNS_MS)?.first()?;
    let started = std::time::Instant::now();
    let timeout = Duration::from_millis(PROBE_TIMEOUT_CONN_MS);
    let stream = std::net::TcpStream::connect_timeout(&addr, timeout).ok()?;
    let ms = started.elapsed().as_millis().max(1) as u64;
    drop(stream);
    Some(ms)
}

/// 这个入口是不是本机回环。回环的 TCP 连接不经过网卡，量出来是 0 ms，
/// 对「网络快不快」没有任何信息量，所以干脆不给数。
pub(crate) fn is_loopback_base(base: &str) -> bool {
    match host_port_of(base) {
        Some((host, _)) => {
            if host.eq_ignore_ascii_case("localhost") {
                return true;
            }
            match host.parse::<std::net::IpAddr>() {
                Ok(ip) => ip.is_loopback(),
                Err(_) => false,
            }
        }
        None => false,
    }
}

/// 探一个入口：返回 (是否通, 耗时 ms, HTTP 状态码, 不通的原因)。
pub fn probe_detail(base: &str, pin: &str) -> (bool, u64, u16, String, String) {
    probe_detail_with(base, pin, probe_timeout_for(base))
}

/// [`probe_detail`] 的显式超时版。
///
/// Tailcat 的入口是回环地址，但它背后是隧道：按「内网 800ms」判定会把还活着的隧道
/// 判成超时，`ok` 一翻就触发换线。这类线路自己指定一档更宽的超时。
///
/// 两段计时分开记：DNS 有上界（见 [`resolve_bounded`]），连接与首字节由 agent 的
/// 超时各自管住，所以最坏耗时是 `DNS 上界 + 请求超时`，不再是无上限。
/// 探测结果：通没通、耗时、状态码、原因、以及电脑端插件集合的版本哈希。
///
/// 最后一个值是 `x-dsh-pocket-plugin-rev`：代理在 `?pocket-check=1` 上顺手带回。
/// 手机端拿它判「插件包换代了没有」——换代才清缓存，本地重新打包不算换代。
pub fn probe_detail_with(base: &str, pin: &str, timeout_ms: u64) -> (bool, u64, u16, String, String) {
    let started = std::time::Instant::now();
    // 先自己解一次域名：解不出来立刻判不通，别把几十秒交给系统解析器。
    if let Some((host, port)) = host_port_of(base) {
        let literal = host.parse::<std::net::IpAddr>().is_ok();
        if !literal && !host.eq_ignore_ascii_case("localhost") && resolve_bounded(&host, port, PROBE_TIMEOUT_DNS_MS).is_none() {
            let ms = started.elapsed().as_millis() as u64;
            return (false, ms, 0, generated::i18n::t("域名解析超时", &[]), String::new());
        }
    }
    // `?pocket-check=1` 是代理专门留的廉价探针：不转发上游、不返回首页大 HTML。
    // 带对的 ?token= 时回 204 空体；不带 token 时落到密码验证页（实测 200）。
    // 只要拿到 <500 的状态码就说明线路通，不依赖具体是 200 还是 204。
    // 改前探的是 `GET /`，每次都要代理把上游几百 KB 页面整个搬一遍。
    //
    // 不带 token 时这个请求不会走进「密码尝试」计数（服务端只在带 ?token= 时才记一次），
    // 所以后台探测不会把用户的 IP 探进限流锁定里。
    // 预检在密码门之后：不带 token 只会拿到登录页（200 HTML），哈希头也就不会出现。
    // 带对的 token 时代理回 204 + `x-dsh-pocket-plugin-rev`，那才是我们要的那一跳。
    let mut url = format!("{}/?pocket-check=1", base.trim_end_matches('/'));
    let pin = pin.trim();
    if !pin.is_empty() {
        url.push_str("&token=");
        url.push_str(&urlencode(pin));
    }
    let res = app_tagged(agent_for_timeout(timeout_ms).get(&url)).call();
    let ms = started.elapsed().as_millis() as u64;
    match res {
        Ok(r) => {
            let code = r.status();
            let ok = code < 500;
            let rev = r.header(PLUGIN_REV_HEADER).unwrap_or("").to_string();
            let note = if ok { String::new() } else { bad_status_note(code, r) };
            (ok, ms, code, note, rev)
        }
        // 3xx/4xx 会被 ureq 当成 Err(Status)；能拿到状态码说明线路是通的
        Err(ureq::Error::Status(code, resp)) => {
            let ok = code < 500;
            let rev = resp.header(PLUGIN_REV_HEADER).unwrap_or("").to_string();
            let note = if ok { String::new() } else { bad_status_note(code, resp) };
            (ok, ms, code, note, rev)
        }
        Err(e) => (false, ms, 0, why_failed(&e, timeout_ms), String::new()),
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
    // 复用进程级 agent（连接池），别再每次新建：预检在「打开」和后台回切里都会跑到。
    match app_tagged(probe_agent_for(base).get(&url)).call() {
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
    // 不传密码：这条只用来问「地址通不通」，不关心插件包哈希。
    let (ok, ms, code, _, _) = probe_detail(base, "");
    (ok, ms, code)
}

fn entry_url(server: &Server, channel: &str) -> Option<String> {
    entry_url_with_base(server, channel, "")
}

/// `entry_url` 的可注入底稿版本：第三条线路 Tailcat 的回环入口不在地址簿里，
/// 而在探测状态里（Kotlin 上报的转发端口）。传空 base 时行为与原来一致。
fn entry_url_with_base(server: &Server, channel: &str, tailcat_base: &str) -> Option<String> {
    let (base, pin) = match channel {
        "relay" | "wan" => (&server.wan_url, &server.wan_pin),
        "tailcat" => return Some(tailcat_entry(tailcat_base, &server.wan_pin)),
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

/// Tailcat 隧道的页面入口。回环转发口由 Kotlin 上报，没起来就返回空串
/// （调用方据此判「这条线没配置」，不导航到一个空地址）。
/// 隧道流量在代理眼里算公网，所以带的是中转那套密码。
fn tailcat_entry(tailcat_base: &str, pin: &str) -> String {
    let base = tailcat_base.trim().trim_end_matches('/');
    if base.is_empty() {
        return String::new();
    }
    // 空入口和空 base 都回空串，调用方用 `is_empty` 判定，不会误导航。
    if base.trim().is_empty() {
        return String::new();
    }
    if pin.trim().is_empty() {
        format!("{base}/")
    } else {
        format!("{base}/?token={}", urlencode(pin.trim()))
    }
}

/// 本机回环中继的端口，由 Kotlin 启动中继后上报（`shell.lineRelayPort`）。
///
/// 0 表示「没有中继」：桌面端永远是这个值，安卓上中继起不来时也是。
/// 用它作开关，而不是布尔量——拼地址本来就要端口，两个状态合成一个，少一个能对不上的地方。
static LINE_RELAY_PORT: std::sync::atomic::AtomicU16 = std::sync::atomic::AtomicU16::new(0);

/// 当前的中继端口。0 ＝ 没有中继，调用方退回直连各线路的真实地址。
pub(crate) fn relay_port() -> u16 {
    LINE_RELAY_PORT.load(std::sync::atomic::Ordering::Relaxed)
}

/// 回环中继的默认端口。
///
/// 和 Kotlin 的 `LineRelay.PREFERRED_PORT` 是同一个数，两边各写一份是刻意的：
/// Rust 读不到 Kotlin 的常量，反过来也一样。守卫
/// `test/guards/line-relay-port.test.js` 对着两处字面量做等值断言，改一边就必须改另一边。
pub const RELAY_PORT: u16 = 47821;

/// 每台电脑一个常驻 WebView 时，两个槽位各占一个回环 IP + 端口。
///
/// 为什么必须换 IP：cookie 按域名存、不按端口存（RFC 6265）。只换端口的话
/// 两台电脑共用一个 cookie 罐子，A 机的 token 会发给 B 机，验不过就进登录页。
/// 127.0.0.0/8 整段在本机回环都可达，两个 IP + 两个端口 ⇒ cookie 与缓存天然分开。
pub const RELAY_IP_A: &str = "127.0.0.2";
pub const RELAY_PORT_A: u16 = 47821;
pub const RELAY_IP_B: &str = "127.0.0.3";
pub const RELAY_PORT_B: u16 = 47822;

/// 端口 → 回环 IP。Kotlin 只报端口（它自己知道绑哪个 IP），这里按端口推 IP。
/// 非 47822 一律当 A 槽——单中继的历史路径也落在 A。
fn relay_ip_for_port(port: u16) -> &'static str {
    if port == RELAY_PORT_B { RELAY_IP_B } else { RELAY_IP_A }
}

/// 回环中继此刻是否真的能连上。
///
/// 端口原本只靠 Kotlin 通过 `shell.lineRelayPort` 报上来。那条路依赖 JNI 桥的时序：
/// 壳先起来、桥后就绪时提交会丢，端口就永远停在 0——页面于是开在真实线路上，
/// 插件缓存不命中、换网必重载，症状看起来像「中继没生效」。
/// 与其信一个可能没送到的数字，不如直接连一下本机回环：连不上就是没起，连得上就能用。
fn relay_reachable(ip: &str, port: u16) -> bool {
    if port == 0 {
        return false;
    }
    let mut octets = [127u8, 0, 0, 1];
    for (i, part) in ip.split('.').enumerate().take(4) {
        octets[i] = part.parse().unwrap_or(1);
    }
    let addr = std::net::SocketAddr::from((octets, port));
    std::net::TcpStream::connect_timeout(&addr, std::time::Duration::from_millis(300)).is_ok()
}

/// 实际该用的中继端口：报上来的优先（它可能是抢占失败后换的随机口），
/// 其次试默认端口（桥丢包时靠这一步兜住），两条都不通就是 0。
pub(crate) fn effective_relay_port() -> u16 {
    let reported = relay_port();
    if relay_reachable(relay_ip_for_port(reported), reported) {
        return reported;
    }
    if relay_reachable(RELAY_IP_A, RELAY_PORT_A) {
        return RELAY_PORT_A;
    }
    0
}

/// 按机器算它该用的中继端口。常驻槽位表里登记了就用那个，否则退回全局端口。
///
/// 这样 A、B 两台电脑各走各的回环口：切机器时只切前台 WebView，不导航，
/// 也不串 cookie（两个 IP + 两个端口 = 两个独立 origin）。
pub(crate) fn relay_port_for(machine: &str) -> u16 {
    let slots = RELAY_SLOTS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(slot) = slots.iter().find(|(id, _)| id == machine) {
        return slot.1;
    }
    drop(slots);
    effective_relay_port()
}

/// 按机器算它该用的完整回环地址（IP + 端口），不验活。
/// 布局判断（页面是不是停在回环口）要的是「该在哪个地址」，不是「现在连不连得上」。
pub(crate) fn relay_addr_for(machine: &str) -> (String, u16) {
    relay_addr_with_probe(machine, effective_relay_port)
}

/// 槽位命中就用槽位端口；没命中才调 `probe` 探全局中继。
/// 探针可注入，用来钉住「探测期间不持 RELAY_SLOTS」这条约束。
pub(crate) fn relay_addr_with_probe(machine: &str, probe: impl FnOnce() -> u16) -> (String, u16) {
    // 先把槽位端口拷出来、把锁放下，再探全局中继：probe 最多两轮 300ms TCP，
    // 持锁探会让 relaySlots / rememberRelayPort 一起堵在后面。
    let slot_port = {
        let slots = RELAY_SLOTS.lock().unwrap_or_else(|e| e.into_inner());
        slots.iter().find(|(id, _)| id == machine).map(|(_, p)| *p)
    };
    let port = match slot_port {
        Some(p) => p,
        None => probe(),
    };
    (relay_ip_for_port(port).to_string(), port)
}

/// 按机器算它该用的回环地址，验活后再给。不拿一个没起来的口糊页面。
pub(crate) fn effective_relay_addr(machine: &str) -> Option<(String, u16)> {
    let (ip, port) = relay_addr_for(machine);
    if relay_reachable(&ip, port) {
        Some((ip, port))
    } else {
        None
    }
}

/// Kotlin 上报中继端口。重复上报同一个值无副作用。
pub(crate) fn set_relay_port(port: u16) {
    LINE_RELAY_PORT.store(port, std::sync::atomic::Ordering::Relaxed);
}

/// 首次登记一台机器的槽位端口。resident_target 算地址前调，避免异步 relaySlots
/// 还没到就算成 A 的地址。已有记录时更新端口。
pub(crate) fn remember_relay_port(machine: &str, port: u16) {
    let mut slots = RELAY_SLOTS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(slot) = slots.iter_mut().find(|(id, _)| id == machine) {
        slot.1 = port;
    } else {
        slots.push((machine.to_string(), port));
    }
}

/// 常驻 WebView 槽位表：(machine id, 端口)。Kotlin 建/淘汰 WebView 后报上来。
/// 端口决定 IP（见 relay_ip_for_port），这里只存端口。
static RELAY_SLOTS: std::sync::Mutex<Vec<(String, u16)>> = std::sync::Mutex::new(Vec::new());


/// Kotlin 侧槽位分配变化时整表替换。重复上报同一个分配无副作用。
pub(crate) fn set_relay_slots(slots: Vec<(String, u16)>) {
    let mut cur = RELAY_SLOTS.lock().unwrap_or_else(|e| e.into_inner());
    *cur = slots;
}

/// 手机端页面的地址：有中继就停在回环口，没有就直连该线路。
///
/// 停在回环口是「换网不重载」的前提：页面地址不变，换线只换中继的转发目标，
/// 页面里的 SSE / WebSocket 自己重连，草稿和滚动位置都不丢。
///
/// 端口单独传，是为了能单测——用全局量测等于测全局。
fn relay_entry(port: u16, server: &Server, channel: &str) -> Option<String> {
    if port == 0 {
        return None;
    }
    let line = line::LineId::parse(channel)?;
    let pin = match line {
        line::LineId::Lan => &server.lan_pin,
        _ => &server.wan_pin,
    };
    // 三条线都要配过地址才谈得上「能用这条线」：内网看 lan_url，其余看 wan_url。
    let base = match line {
        line::LineId::Lan => &server.lan_url,
        _ => &server.wan_url,
    };
    if base.trim().is_empty() {
        return None;
    }
    let ip = relay_ip_for_port(port);
    Some(if pin.trim().is_empty() {
        format!("http://{ip}:{port}/")
    } else {
        format!("http://{ip}:{port}/?token={}", urlencode(pin.trim()))
    })
}

/// `relay_entry` 的可注入版本：中继没起来时退回直连地址。
fn view_entry_with(
    port: u16,
    server: &Server,
    channel: &str,
    tailcat_base: &str,
) -> Option<String> {
    if let Some(url) = relay_entry(port, server, channel) {
        return Some(url);
    }
    entry_url_with_base(server, channel, tailcat_base)
}

/// 页面该去的地址（导航用）。探测不走这里：探的是线路本身，不能穿过中继。
///
/// 按机器取槽位：每台常驻电脑各有一个回环口，切回去不导航、也不串 cookie。
/// 没有槽位登记（单中继历史路径 / 桌面端）就退回全局端口。
fn view_entry(server: &Server, channel: &str, tailcat_base: &str) -> Option<String> {
    let port = relay_port_for(&server.id);
    view_entry_with(port, server, channel, tailcat_base)
}

/// 当前页是不是停在本机回环口。两个槽位的地址都认。
///
/// 「这台电脑的页面该停在哪个地址」由机器槽位决定；这里只判断当前页是不是
/// 落在任一槽位上——换线时据此决定要不要导航。
#[cfg(mobile)]
fn page_on_relay(app: &AppHandle) -> bool {
    let Some(view) = app
        .get_webview_window("main")
        .or_else(|| app.webview_windows().values().next().cloned())
    else {
        return false;
    };
    let Ok(cur) = view.url() else {
        return false;
    };
    // 收口到 view_state 的统一分类原语：先排除原生本地页，再认回环 host 白名单。
    // 与 recover_active_view 共用同一份「当前页在哪」判据，不再各自拼 scheme + host。
    crate::view_state::is_relay_host_page(
        Some(cur.as_str()),
        crate::view_state::LOCAL_APP_HOST,
        RELAY_IP_A,
        RELAY_IP_B,
    )
}

/// 桌面端没有中继，这个判定恒假。
#[cfg(desktop)]
fn page_on_relay(_app: &AppHandle) -> bool {
    false
}

/// 两个地址是不是同一个来源（scheme + host + port）。
///
/// 只比这三样，不比完整 URL：页面进了 DSH 之后地址栏的 query 会随着
/// token 握手变化，而 `entry_url` 拼出来的还带着 token，拿整串比永远不等。
/// 反过来 scheme 也要比：同一台机器 http 与 https 是两个 cookie 域，
/// 认错了会直接注入到一个没登录的页面上，症状是「点了没反应」。
fn same_origin(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme()
        && a.host_str() == b.host_str()
        && a.port_or_known_default() == b.port_or_known_default()
}

/// 手机端：当前那一个 webview 是不是已经停在这台电脑的某个页面上。
///
/// 命中就该原地注入切会话，而不是再导航一次——手机只有一个 webview，
/// 导航一次等于整页重载：白屏、会话列表重拉、没发出去的草稿被冲掉。
/// 只在当前页面是 http/https 时才认：停在本地列表页（`tauri.localhost`）时
/// 必须走导航，否则脚本打在自己写的页面上，什么也不会发生。
#[cfg(mobile)]
fn mobile_page_on_server(app: &AppHandle, server: &Server) -> bool {
    let Some(view) = app
        .get_webview_window("main")
        .or_else(|| app.webview_windows().values().next().cloned())
    else {
        return false;
    };
    let Ok(cur) = view.url() else {
        return false;
    };
    if !matches!(cur.scheme(), "http" | "https") {
        return false;
    }
    // 有中继时页面永远停在 <回环 IP>:<端口>，三条线的真实入口都不在这个地址上，
    // 拿它们比一个也不等。能不能原地注入由调用方按「active 是不是这台」判，
    // 这里只确认页面确实是那张远程页，不是本地列表页。
    let (slot_ip, slot_port) = relay_addr_for(&server.id);
    if cur.scheme() == "http"
        && cur.host_str() == Some(slot_ip.as_str())
        && cur.port_or_known_default() == Some(slot_port)
    {
        return true;
    }
    // 三条线都要比：漏了 tailcat 的话，停在 Tailcat 页面时会被判成「不在
    // 这台电脑的页面上」，于是再点一次就整页重载，草稿和滚动位置全丢。
    line::LineId::ALL.iter().any(|line| {
        entry_url(server, line.as_str())
            .and_then(|u| Url::parse(&u).ok())
            .is_some_and(|entry| same_origin(&cur, &entry))
    })
}


/// 断线/重启恢复（issue：关掉或重启 dsh web 后 pocket 静默死亡）：
/// 判断「该对正在使用的这条线路做一次重导航恢复」是否成立。
///
/// 触发条件只有一个：上一轮 active 线路是**离线**的、本轮**通了**（offline→online 跃变）。
/// 这正是「dsh web 被关/重启、代理跟着一起死，然后又活过来」的典型状态：代理起来后
/// pocket-check 端点恢复响应，但旧登录 cookie 已随 sessionKey 一起失效，页面停在 401。
/// 此时用带 PIN 的 `entry_url` 重新导航一次，服务端就能重新种 cookie，把僵死的页面救回来。
///
/// 纯函数：只吃状态，不做任何网络或导航动作，便于单测覆盖全部分支。
/// `prev_online` 传 `None` 表示「还没有上一轮基线」（刚连上/刚切机），不恢复，避免误重载。
fn recovery_target(
    prev_online: Option<bool>,
    active: &Option<(String, String)>,
    cur: &HashMap<String, LineStatus>,
    servers: &[Server],
) -> Option<(String, String)> {
    // 必须明确知道上一轮是离线的，才谈得上「恢复」
    if prev_online != Some(false) {
        return None;
    }
    let (id, channel) = active.as_ref()?;
    // 只认本轮确实探到的这条线路：active 记的 channel 决定看哪条线的通断。
    // 走 LineId::parse 而不是比字面量——relay/tailcat 不是 "wan"，
    // 按字面量分支会让它们读成内网，把「内网恢复」误当成「当前线路恢复」。
    let line = line::LineId::parse(channel)?;
    let ls = cur.get(id)?;
    if !ls.ok_for(line) {
        return None;
    }
    let server = servers.iter().find(|s| &s.id == id)?;
    // 带 PIN 的地址重新导航 → 服务端重新种 cookie（无感恢复）。
    // Tailcat 的入口不在地址簿里（是探测状态里的回环转发口），必须把 base 带进去，
    // 否则算出来是空地址，恢复动作会把页面导航到空白。
    let url = entry_url_with_base(server, channel, &ls.tailcat_base)?;
    if url.trim().is_empty() {
        return None;
    }
    Some((id.clone(), url))
}

/// 一轮并发探测结束后重新读 active。循环开头那份快照只用来记录
/// 「探测期间换了机器/线路」，绝不拿来判恢复或导航。
pub(crate) fn recovery_active_after_probes(
    shared: &Shared,
    snapshot: &Option<(String, String)>,
) -> Option<(String, String)> {
    let active = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        st.active.clone()
    };
    if snapshot.as_ref() != active.as_ref() {
        crate::native_log::log(format!(
            "[recover] active 在探测期间变化：{snapshot:?}→{active:?}，按新值判定"
        ));
    }
    active
}

/// 纯判定：拿探测后重新读到的 active 和本轮该线的通断，更新基线并决定要不要恢复。
pub(crate) fn recovery_after_probes(
    active: &Option<(String, String)>,
    online: bool,
    cur: &HashMap<String, LineStatus>,
    servers: &[Server],
    last_active_key: &mut Option<(String, String)>,
    last_online: &mut Option<bool>,
) -> Option<(String, String, String)> {
    let (id, channel) = active.as_ref()?;
    let key = (id.clone(), channel.clone());
    // 换了机器或线路：基线作废重建，本轮不触发恢复（避免刚连上就误重载）。
    if last_active_key.as_ref() != Some(&key) {
        *last_active_key = Some(key);
        *last_online = None;
        return None;
    }
    let prev = match *last_online {
        Some(prev) => prev,
        None => {
            *last_online = Some(online);
            return None;
        }
    };
    let target = if !prev && online {
        recovery_target(Some(prev), active, cur, servers)
    } else {
        None
    };
    *last_online = Some(online);
    target.map(|(rid, url)| (rid, channel.clone(), url))
}

/// 某条线上存的密码还认不认：拿它去问代理（见 [`pin_valid`]）。
fn pin_line_valid(server: &Server, channel: &str) -> Option<bool> {
    let (base, pin) = match channel {
        "relay" | "wan" => (&server.wan_url, &server.wan_pin),
        // Tailcat 走回环转发口，没法拿地址簿里的公网 base 去校验 PIN；
        // 它的连通性由 probe 那条线自己判（连上了就是通了）。
        "tailcat" => return None,
        _ => (&server.lan_url, &server.lan_pin),
    };
    pin_valid(base, pin)
}

/// 「打开」时并发预检的结果按线路分槽。
///
/// Relay 与 Tailcat 共用 WAN PIN，但 Tailcat 走回环口，没有独立的 PIN 预检
/// （[`pin_line_valid`] 对它恒返回 None）。以前 Tailcat 的 None 和 Relay 的结论
/// 一起写进 wan 槽：先到的 None 会把轮换后的密码结论抹掉。现在分槽记账，
/// Tailcat 自己的结果只落 tailcat，WAN PIN 的结论只由 Relay 那一路给。
#[derive(Clone, Copy, Debug, Default)]
struct PinVerdicts {
    lan: Option<bool>,
    lan_done: bool,
    wan: Option<bool>,
    wan_done: bool,
    tailcat: Option<bool>,
    tailcat_done: bool,
}

/// 一条预检回包。LanProbe 是内网连通性，不属于密码结论槽。
enum Precheck {
    LanProbe(bool, u64),
    PinLan(Option<bool>),
    PinWan(Option<bool>),
    PinTailcat(Option<bool>),
}

fn apply_precheck(v: &mut PinVerdicts, pre: Precheck) {
    match pre {
        Precheck::LanProbe(_, _) => {}
        Precheck::PinLan(x) => {
            v.lan = x;
            v.lan_done = true;
        }
        Precheck::PinWan(x) => {
            v.wan = x;
            v.wan_done = true;
        }
        Precheck::PinTailcat(x) => {
            v.tailcat = x;
            v.tailcat_done = true;
        }
    }
}

/// 这条线用哪套 PIN。Tailcat 和 Relay 一样吃中转密码。
fn line_uses_wan_pin(ch: &str) -> bool {
    matches!(
        line::LineId::parse(ch),
        Some(line::LineId::Relay) | Some(line::LineId::Tailcat)
    )
}

/// 本线密码作废时退到哪条线。与下面 fallback 分支共用，避免两处规则漂移。
fn fallback_line_for(ch: &str) -> &'static str {
    if matches!(line::LineId::parse(ch), Some(line::LineId::Relay)) {
        "lan"
    } else {
        "wan"
    }
}

/// 预检收齐判据：本线结论必到；有回退候选时，另一条线的结论也要到。
///
/// 只看本线就收尾，会在「本线密码错、另一条线还可用」时把回退依据留成 None，
/// 用户直接收到「密码变了」而不是自动切过去。总等待由调用方的
/// CONNECT_DEADLINE_MS 兜底，不会因为多等一条线而无限挂住。
fn precheck_verdicts_ready(
    decided: &str,
    probe_ready: bool,
    expected_lan: bool,
    expected_wan: bool,
    v: &PinVerdicts,
) -> bool {
    if !probe_ready {
        return false;
    }
    let own_done = if line_uses_wan_pin(decided) {
        v.wan_done
    } else {
        v.lan_done
    };
    if !own_done {
        return false;
    }
    let other = fallback_line_for(decided);
    let (other_expected, other_done) = if line_uses_wan_pin(other) {
        (expected_wan, v.wan_done)
    } else {
        (expected_lan, v.lan_done)
    };
    !(other_expected && !other_done)
}

pub(crate) fn urlencode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

// ---------- 工作区抽屉：从每台机器的插件拉会话快照 ----------
//
// 数据来源是各机器 dsh-pocket 插件的本地端点（lib/sessions.mjs）。壳只做「聚合 + 转发」：
// 哪条会话属哪个工作区、哪些已归档，全由插件算好——壳不理解归档语义，否则两处规则迟早漂移。

/// 会话快照端点路径（与 lib/sessions.mjs 的 SESSIONS_PATH 同值，守卫测试盯着）。
const SESSIONS_PATH: &str = "/__dsh-pocket/sessions";
/// 归档端点路径（与 lib/archive.mjs 的 ARCHIVE_PATH 同值）。原生模式没有 DSH 页面钩子，
/// 右滑归档只能经这条带 PIN 的本地端点写宿主注册表。
const ARCHIVE_PATH: &str = "/__dsh-pocket/archive";
/// 原生加号建会话端点路径（与 lib/native-new-session.mjs 的 NEW_SESSION_PATH 同值）。
/// 原生模式没有 DSH 页面钩子，建会话只能经这条带 PIN 的本地端点写宿主。
const NEW_SESSION_PATH: &str = "/__dsh-pocket/native/new-session";
/// 会话推流端点（与 lib/sessions.mjs 的 SESSIONS_STREAM_PATH 同值，守卫测试盯着）。
const SESSIONS_STREAM_PATH: &str = "/__dsh-pocket/sessions/stream";
/// SSE 帧名。patch 带单会话权威状态；snapshot 与 signal 只唤醒全量重拉。
const SESSIONS_FRAME_SNAPSHOT: &str = "snapshot";
const SESSIONS_FRAME_SIGNAL: &str = "signal";
const SESSIONS_FRAME_PATCH: &str = "patch";
/// 会话产物快照端点（与 lib/artifacts.mjs 的 ARTIFACTS_PATH 同值，守卫测试盯着）。
const ARTIFACTS_PATH: &str = "/__dsh-pocket/artifacts";
/// 会话产物推流端点（与 lib/artifacts.mjs 的 ARTIFACTS_STREAM_PATH 同值，守卫测试盯着）。
const ARTIFACTS_STREAM_PATH: &str = "/__dsh-pocket/artifacts/stream";
/// 原生事件 kind：右侧抽屉产物区（Kotlin NativeShellSink.KIND_ARTIFACTS 同值）。
const KIND_ARTIFACTS: &str = "artifacts";
/// 积分快照端点（与 lib/credits.mjs 的 CREDITS_PATH 同值，守卫测试盯着）。
const CREDITS_PATH: &str = "/__dsh-pocket/credits";
/// 原生事件 kind：右侧抽屉积分区（Kotlin NativeShellSink.KIND_CREDITS 同值）。
const KIND_CREDITS: &str = "credits";
/// 产物文件下载端点（与 lib/artifacts.mjs 的 FILE_DOWNLOAD_PATH 同值）。
/// 立面里的下载链接由壳注入这个值，不在 JS 里硬编码第二份（SSOT）。
const FILE_DOWNLOAD_PATH: &str = "/__dsh-pocket/file";
/// 改动文件 diff 端点（与 lib/artifacts-diff.mjs 的 CHANGES_DIFF_PATH 同值）。
const CHANGES_DIFF_PATH: &str = "/__dsh-pocket/changes-diff";
/// 右栏 Git 文件 diff 端点（与 lib/git-diff.mjs 的 GIT_DIFF_PATH 同值）。
const GIT_DIFF_PATH: &str = "/__dsh-pocket/git-diff";
/// 任务/子代理计数端点（与 lib/live.mjs 的 LIVE_PATH 同值，守卫测试盯着）。
const LIVE_PATH: &str = "/__dsh-pocket/live";
/// 兜底聚合的间隔（秒）。改名/新建会话由 SSE 长连接即时唤醒，这里只兜住
/// 「订阅断了还没重连上」的那段窗口，不再靠 10 秒轮询撑实时性。
const SESSIONS_SYNC_SECS: u64 = 30;
/// 积分兜底轮询间隔（秒）。插件侧缓存 120 秒，60 秒拉一次足够及时，也不空转。
/// 积分端点没有 SSE，配置变更与页面前后台切换由 credits_bus 的 gen 唤醒。
const CREDITS_SYNC_SECS: u64 = 60;
/// SSE 长连接的连上超时（秒）：一条线连不上就换下一条试试。
const SESSIONS_STREAM_CONNECT_SECS: u64 = 5;
/// SSE 长连接的单次读超时（秒）。插件每 20 秒发一次 `: ping` 心跳，读超时要大于它，
/// 否则连接会被误判断开。超时返回当作「这一拍没数据」继续读，不拆线。
const SESSIONS_STREAM_READ_SECS: u64 = 30;
/// 一条 SSE 流断开后的重连退避（秒）：插件重启时要给它时间回来，也不该空转猛连。
const SESSIONS_STREAM_RETRY_SECS: u64 = 3;
/// 插件没有推流端点（404）时的退避（秒）：这类机器由 30 秒兜底轮询覆盖，
/// 订阅线程按这个间隔慢重试，升级插件后一个周期内就能接上，绝不空转猛连。
const SESSIONS_STREAM_OLD_PLUGIN_RETRY_SECS: u64 = 60;
/// 订阅线程等待「地址簿/网络/前台变化」的周期（秒）：即使没信号也定期回看状态。
const SESSIONS_SUB_IDLE_SECS: u64 = 5;

/// 单台机器拉快照的单条线路超时（毫秒）。内网抖一下不该让抽屉等三秒。
const SESSIONS_TIMEOUT_MS: u64 = 5000;
/// 一台机器这一轮的总预算。两台电脑互不干扰的前提：离线那台最多占 3 秒，
/// 不把另一台的会话一起扣住。机内仍按内网 → 公网顺序试，预算按剩余时间收紧。
const SESSION_MACHINE_BUDGET_MS: u64 = 3000;
/// enroll POST 的超时（毫秒）。服务端要推助手重载节点再等它产出隧道地址，
/// 预算与 tailcat-session 的 ENROLL_TIMEOUT_MS（6 秒）对齐，不能沿用 2500ms 的快照超时。
const ENROLL_HTTP_TIMEOUT_MS: u64 = 8_000;
/// 会话接口回了「要密码/被锁」之后，这台电脑多久不再自动去试。
///
/// 必须比代理的限速窗口（60 秒滑动窗口）长，否则冷却一结束就又被自己锁回去。
const SESSION_AUTH_HOLD: Duration = Duration::from_secs(180);

/// 更新清单地址：构建时从 app/.env 的 VITE_UPDATE_URL 烘进来（见 src-tauri/build.rs）。
///
/// 客户端 update.js 读的是同一个键，所以这里不会出现第二份写死的地址。
const UPDATE_URL: &str = env!("DSH_POCKET_UPDATE_URL");
/// 更新清单的复查间隔（秒）：清单本身很小（几百字节），两分钟一次换来的
/// 是「点版本号说的就是当下」——间隔拉到几小时，刚发版时抽屉里必然说「已是最新」。
const UPDATE_CHECK_SECS: u64 = 120;
/// 取清单的超时（毫秒）：慢网也不该把启动拖住，它跑在后台线程里。
const UPDATE_TIMEOUT_MS: u64 = 8000;

/// 首轮取数前的 loading 帧。只唤醒右抽屉骨架，不写回快照、不参与内容差分。
fn loading_frame(at: u64) -> serde_json::Value {
    serde_json::json!({ "loading": true, "at": at, "servers": [] })
}

/// 一次性闸门：第一次返回 true，之后恒 false。
/// 每轮兜底都发 loading，右栏就会随 30 s / 60 s 周期反复闪回骨架。
fn take_initial_loading(sent: &mut bool) -> bool {
    if *sent {
        false
    } else {
        *sent = true;
        true
    }
}

/// 取一次更新清单；没配地址或网络失败都返回 None（保持上一次的缓存）。
///
/// 只做「取回来放着」，比版本号、挑哪个包这些判断留给用它的地方——
/// 壳只需要知道「最新版本号是多少、这一端该下哪个文件」。
pub(crate) fn fetch_update_info_result() -> Result<serde_json::Value, String> {
    if UPDATE_URL.is_empty() {
        return Err(generated::i18n::t("还没配更新服务器", &[]));
    }
    // 这里**不能**用探测那套 agent：探活要的是「到底通不通」，所以 redirects(0)，
    // 而清单地址在服务器上是一次 301（`/dsh-pocket/update.json` → `/update.json`），
    // 不跟随就等于永远取不到，页面只会说「还没配更新服务器」。清单是可信的自家地址，
    // 跟随重定向没有风险。
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_millis(UPDATE_TIMEOUT_MS))
        .build();
    let res = agent
        .get(UPDATE_URL)
        .set("user-agent", concat!("dsh-pocket-app/", env!("CARGO_PKG_VERSION")))
        .call()
        .map_err(|e| generated::i18n::t("取更新清单失败：{e}", &[("e", &e.to_string())]))?;
    let body = res.into_string().map_err(|e| generated::i18n::t("更新清单读取失败：{e}", &[("e", &e.to_string())]))?;
    let data: serde_json::Value = serde_json::from_str(&body).map_err(|e| generated::i18n::t("更新清单格式错误：{e}", &[("e", &e.to_string())]))?;
    if !data.get("version").is_some_and(|v| v.is_string()) {
        return Err(generated::i18n::t("更新清单缺少版本号", &[]));
    }
    Ok(data)
}

/// 后台轮询只要 Option：失败就保持上一次缓存，界面不该因为一次抖动就丢掉已知清单。
pub(crate) fn fetch_update_info() -> Option<serde_json::Value> {
    fetch_update_info_result().ok()
}

/// 取到清单后推给已经开着的页面。
///
/// 立面里的 `UPDATE` 是**注入那一刻**烘进脚本的常量：App 刚起来就先打开了页面时，
/// 那次 fetch 多半还没回来，页面里那份就是 null（点版本号只会说「还没配更新服务器」）。
/// 所以取到之后要补推一次，立面的点击处理优先读 `window.__pocketUpdate`。
fn push_update_info(app: &AppHandle, shared: &Shared) {
    let info = shared.lock().unwrap_or_else(|e| e.into_inner()).update_info.clone();
    if info.is_null() {
        return;
    }
    let lit = serde_json::to_string(&info).unwrap_or_else(|_| "null".to_string());
    let js = format!("window.__pocketUpdate = {lit};");
    #[cfg(desktop)]
    {
        // 桌面端每台机器/每条线各一个子 webview，全推一遍：哪一页在屏幕上都能立刻拿到新清单。
        if let Some(window) = app.get_window("main") {
            for webview in window.webviews() {
                let _ = webview.eval(&js);
            }
        } else {
            for webview in app.webview_windows().values() {
                let _ = webview.eval(&js);
            }
        }
    }
    #[cfg(mobile)]
    {
        if let Some(webview) = app.get_webview("main") {
            let _ = webview.eval(&js);
        }
    }
}

/// 后台线程：启动时取一次，失败就每分钟重试（最多一小时），成功之后按
/// UPDATE_CHECK_SECS 复查，变了才推给已开页面。
///
/// 取到就写进 state 并推给已开页面——这样「点版本号」不需要任何网络往返。
fn spawn_update_check(app: AppHandle, shared: Shared) {
    std::thread::spawn(move || {
        let mut tries = 0u32;
        loop {
            if let Some(info) = fetch_update_info() {
                let changed = {
                    let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
                    let changed = st.update_info != info;
                    st.update_info = info;
                    changed
                };
                if changed {
                    push_update_info(&app, &shared);
                }
                std::thread::sleep(Duration::from_secs(UPDATE_CHECK_SECS));
                tries = 0;
                continue;
            }
            // 刚开机没网、或清单服务器在重启：一分钟后再试，别直接放弃一个周期。
            tries += 1;
            if tries >= 60 {
                std::thread::sleep(Duration::from_secs(UPDATE_CHECK_SECS));
                tries = 0;
            } else {
                std::thread::sleep(Duration::from_secs(60));
            }
        }
    });
}

/// 当前时间（毫秒）。抽屉快照里的 `at` 用它，前端据此判断数据新旧。
/// 换线策略的冷却与频率窗口也用它——两处必须同一个时间基准，否则窗口算不准。
fn now_ms() -> u64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// 拉快照的地址：带 `?token=<PIN>` 一次性通过鉴权（服务端据此种 cookie）。
fn sessions_url(base: &str, pin: &str) -> String {
    format!("{}{}?token={}", base.trim_end_matches('/'), SESSIONS_PATH, urlencode(pin.trim()))
}

/// 归档地址：同样带 `?token=<PIN>`，走代理统一鉴权，不新增免认证入口。
fn archive_url(base: &str, pin: &str) -> String {
    format!("{}{}?token={}", base.trim_end_matches('/'), ARCHIVE_PATH, urlencode(pin.trim()))
}

/// 原生壳右滑归档：按机器 id 找地址簿，逐条候选线路 POST 到插件的归档端点。
/// 与拉快照共用线路选择，内网不通会自动退 Tailcat / 中转；全失败才回错误。
pub(crate) fn archive_session_on_server(
    shared: &Shared,
    server_id: &str,
    session_id: &str,
) -> Result<(), String> {
    let server_id = server_id.trim();
    let session_id = session_id.trim();
    if server_id.is_empty() || session_id.is_empty() {
        return Err(generated::i18n::t("machine / session 不能为空", &[]));
    }
    let (servers, statuses) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        (st.servers.clone(), st.status.clone())
    };
    let Some(server) = servers.iter().find(|s| s.id == server_id) else {
        return Err(generated::i18n::t("这台电脑不在地址簿里", &[]));
    };
    let body = serde_json::json!({ "sessionId": session_id }).to_string();
    let mut last = String::new();
    for (channel, base, pin) in sessions_candidates(server, statuses.get(&server.id)) {
        let url = archive_url(&base, &pin);
        let res = match app_tagged(build_probe_agent(SESSIONS_TIMEOUT_MS).post(&url))
            .set("content-type", "application/json")
            .send_string(&body)
        {
            Ok(res) => res,
            Err(err) => {
                last = format!("{channel} {}", why_failed(&err, SESSIONS_TIMEOUT_MS));
                continue;
            }
        };
        let code = res.status();
        if code == 200 {
            return Ok(());
        }
        if code == 401 || code == 403 || code == 429 {
            last = generated::i18n::t("{channel} 需要密码或被限速（{code}）", &[("channel", channel), ("code", &code.to_string())]);
            continue;
        }
        last = format!("{channel} HTTP {code}");
    }
    Err(if last.is_empty() { generated::i18n::t("没有可用线路", &[]) } else { last })
}

/// 原生代码查看器：按机器 id 选线路，从插件的文件端点拉工作区内文件文本。
/// 路径白名单 / 大小上限 / 鉴权全由插件侧 `/__dsh-pocket/file` 负责，
/// 这里只挑一条能通的线并原样回传内容，不新增免认证入口。
pub(crate) fn fetch_file_on_server(
    shared: &Shared,
    server_id: &str,
    path_value: &str,
    name: &str,
) -> Result<String, String> {
    let server_id = server_id.trim();
    let path_value = path_value.trim();
    if server_id.is_empty() || path_value.is_empty() {
        return Err(generated::i18n::t("机器 / 路径 不能为空", &[]));
    }
    let (servers, statuses) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        (st.servers.clone(), st.status.clone())
    };
    let Some(server) = servers.iter().find(|s| s.id == server_id) else {
        return Err(generated::i18n::t("这台电脑不在地址簿里", &[]));
    };
    let mut last = String::new();
    for (channel, base, pin) in sessions_candidates(server, statuses.get(&server.id)) {
        let url = format!(
            "{}{}?path={}&name={}&token={}",
            base.trim_end_matches('/'),
            FILE_DOWNLOAD_PATH,
            urlencode(path_value),
            urlencode(name.trim()),
            urlencode(pin.trim()),
        );
        let res = match app_tagged(build_probe_agent(SESSIONS_TIMEOUT_MS).get(&url)).call() {
            Ok(res) => res,
            Err(err) => {
                last = format!("{channel} {}", why_failed(&err, SESSIONS_TIMEOUT_MS));
                continue;
            }
        };
        let code = res.status();
        if code == 200 {
            // 只回文本：二进制文件由下载端点另走 DownloadManager，不塞进 bridge。
            return res.into_string().map_err(|e| generated::i18n::t("读文件回包失败：{e}", &[("e", &e.to_string())]));
        }
        if code == 401 || code == 403 || code == 429 {
            // 403 通常是 path-outside-workspace：把插件的 JSON error 带回去给用户看。
            let detail = res.into_string().unwrap_or_default();
            last = generated::i18n::t("{channel} 拒绝（{code}）：{detail}", &[("channel", channel), ("code", &code.to_string()), ("detail", detail.trim())]);
            continue;
        }
        last = format!("{channel} HTTP {code}");
    }
    Err(if last.is_empty() { generated::i18n::t("没有可用线路", &[]) } else { last })
}

/// 原生代码查看器的 diff 取数：按机器选线路，从插件的 diff 端点取 unified 文本。
/// 两类坐标共用一条通路：git 走 path+scope，会话改动走 sessionId+seq+index。
/// 端点校验、白名单、鉴权全在插件侧，这里不新增免认证入口。
pub(crate) fn fetch_diff_on_server(
    shared: &Shared,
    server_id: &str,
    git_path: &str,
    scope: &str,
    session_id: &str,
    seq: &str,
    index: &str,
) -> Result<String, String> {
    let server_id = server_id.trim();
    if server_id.is_empty() {
        return Err(generated::i18n::t("机器不能为空", &[]));
    }
    let (path_value, scope, session_id, seq, index) = (
        git_path.trim(), scope.trim(), session_id.trim(), seq.trim(), index.trim(),
    );
    let is_git = !path_value.is_empty() && (scope == "staged" || scope == "unstaged");
    let is_change = session_id.len() > 0 && seq.chars().all(|c| c.is_ascii_digit())
        && index.chars().all(|c| c.is_ascii_digit()) && !seq.is_empty() && !index.is_empty();
    if !is_git && !is_change {
        return Err(generated::i18n::t("diff 坐标不完整", &[]));
    }
    let (servers, statuses) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        (st.servers.clone(), st.status.clone())
    };
    let Some(server) = servers.iter().find(|s| s.id == server_id) else {
        return Err(generated::i18n::t("这台电脑不在地址簿里", &[]));
    };
    let mut last = String::new();
    for (channel, base, pin) in sessions_candidates(server, statuses.get(&server.id)) {
        let suffix = if is_git {
            format!("{}?path={}&scope={}&token={}",
                GIT_DIFF_PATH, urlencode(path_value), urlencode(scope), urlencode(pin.trim()))
        } else {
            format!("{}?sessionId={}&seq={}&index={}&token={}",
                CHANGES_DIFF_PATH, urlencode(session_id), urlencode(seq), urlencode(index), urlencode(pin.trim()))
        };
        let url = format!("{}{}", base.trim_end_matches('/'), suffix);
        let res = match app_tagged(build_probe_agent(SESSIONS_TIMEOUT_MS).get(&url)).call() {
            Ok(res) => res,
            Err(err) => {
                last = format!("{channel} {}", why_failed(&err, SESSIONS_TIMEOUT_MS));
                continue;
            }
        };
        let code = res.status();
        if code == 200 {
            let body = res.into_string().map_err(|e| generated::i18n::t("读 diff 回包失败：{e}", &[("e", &e.to_string())]))?;
            let doc: serde_json::Value = serde_json::from_str(&body)
                .map_err(|e| generated::i18n::t("diff 回包不是 JSON：{e}", &[("e", &e.to_string())]))?;
            // 端点 404 时回 JSON {error:...}，没有 text：按「无 diff」处理，不报错打断预览。
            return Ok(doc.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string());
        }
        if code == 401 || code == 403 || code == 429 {
            let detail = res.into_string().unwrap_or_default();
            last = generated::i18n::t("{channel} 拒绝（{code}）：{detail}", &[("channel", channel), ("code", &code.to_string()), ("detail", detail.trim())]);
            continue;
        }
        last = format!("{channel} HTTP {code}");
    }
    Err(if last.is_empty() { generated::i18n::t("没有可用线路", &[]) } else { last })
}

/// 建会话地址：同样带 `?token=<PIN>`，走代理统一鉴权，不新增免认证入口。
fn new_session_url(base: &str, pin: &str) -> String {
    format!("{}{}?token={}", base.trim_end_matches('/'), NEW_SESSION_PATH, urlencode(pin.trim()))
}

/// 原生壳工作区加号：按机器 id 找地址簿，逐条候选线路 POST 到插件的建会话端点。
/// 插件侧调宿主 sessionController.create，回包带新会话 id。
/// 与拉会话共用线路选择，内网不通会自动退 Tailcat / 中转；全失败才回错误。
pub(crate) fn new_session_on_server(
    shared: &Shared,
    server_id: &str,
    workspace_id: &str,
    agent_preset: Option<&str>,
) -> Result<(String, String), String> {
    let server_id = server_id.trim();
    let workspace_id = workspace_id.trim();
    if server_id.is_empty() || workspace_id.is_empty() {
        return Err(generated::i18n::t("机器 / 工作区 不能为空", &[]));
    }
    let (servers, statuses) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        (st.servers.clone(), st.status.clone())
    };
    let Some(server) = servers.iter().find(|s| s.id == server_id) else {
        return Err(generated::i18n::t("这台电脑不在地址簿里", &[]));
    };
    // 模式由用户在新建浮窗里选；没带就交给宿主默认 preset，保持旧行为。
    let mut payload = serde_json::json!({ "workspaceId": workspace_id });
    if let Some(preset) = agent_preset {
        if !preset.trim().is_empty() {
            payload["agentPreset"] = serde_json::Value::String(preset.trim().to_string());
        }
    }
    let body = payload.to_string();
    let mut last = String::new();
    for (channel, base, pin) in sessions_candidates(server, statuses.get(&server.id)) {
        let url = new_session_url(&base, &pin);
        let res = match app_tagged(build_probe_agent(SESSIONS_TIMEOUT_MS).post(&url))
            .set("content-type", "application/json")
            .send_string(&body)
        {
            Ok(res) => res,
            Err(err) => {
                last = format!("{channel} {}", why_failed(&err, SESSIONS_TIMEOUT_MS));
                continue;
            }
        };
        let code = res.status();
        if code != 200 {
            if code == 401 || code == 403 || code == 429 {
                last = generated::i18n::t("{channel} 需要密码或被限速（{code}）", &[("channel", channel), ("code", &code.to_string())]);
            } else {
                last = format!("{channel} HTTP {code}");
            }
            continue;
        }
        let text = res.into_string().map_err(|e| generated::i18n::t("读建会话回包失败：{e}", &[("e", &e.to_string())]))?;
        let value: serde_json::Value = serde_json::from_str(&text)
            .map_err(|_| generated::i18n::t("建会话回包不是合法 JSON", &[]))?;
        if value.get("ok") == Some(&serde_json::Value::Bool(true)) {
            if let Some(id) = value.get("sessionId").and_then(|v| v.as_str()) {
                if !id.trim().is_empty() {
                    // 工作区标题随会话 id 一起回外壳：新会话还没进会话快照，
                    // 抽屉乐观补行与总结条左侧都要这一份显示名。
                    let title = value.get("workspaceTitle").and_then(|v| v.as_str()).unwrap_or("");
                    return Ok((id.to_string(), title.trim().to_string()));
                }
            }
            last = generated::i18n::t("{channel} 宿主没有回会话 id", &[("channel", channel)]);
            continue;
        }
        last = generated::i18n::t("{channel} 建会话失败：{error}", &[("channel", channel), ("error", value.get("error").and_then(|v| v.as_str()).unwrap_or("未知错误"))]);
    }
    Err(if last.is_empty() { generated::i18n::t("没有可用线路", &[]) } else { last })
}

/// 订阅推流的地址：同样带 `?token=<PIN>`。SSE 是长连接，PIN 只在建连时校验一次。
fn sessions_stream_url(base: &str, pin: &str) -> String {
    format!("{}{}?token={}", base.trim_end_matches('/'), SESSIONS_STREAM_PATH, urlencode(pin.trim()))
}

/// 产物快照地址：带 `?token=<PIN>` 一次性通过鉴权。
/// 不传 session 参数：插件侧会解析当前会话（Rust 壳带不出 sessionId）。
fn artifacts_url(base: &str, pin: &str, session: &str) -> String {
    let mut url = format!(
        "{}{}?token={}",
        base.trim_end_matches('/'),
        ARTIFACTS_PATH,
        urlencode(pin.trim()),
    );
    // 明确告诉插件要读哪条会话。原生模式没有页面可报当前会话，
    // 只靠 session/event 推断会指到别的会话，右栏于是恒空。
    if !session.trim().is_empty() {
        url.push_str("&session=");
        url.push_str(&urlencode(session.trim()));
    }
    url
}

/// 产物推流地址：SSE 长连接，PIN 只在建连时校验一次。
/// 必须与 GET 快照带同一个 session：插件按 session 分缓存，
/// 订阅者 key 与 GET key 不一致时 touch 清不到缓存，右栏会一直显示旧快照。
fn artifacts_stream_url(base: &str, pin: &str, session: &str) -> String {
    let mut url = format!(
        "{}{}?token={}",
        base.trim_end_matches('/'),
        ARTIFACTS_STREAM_PATH,
        urlencode(pin.trim()),
    );
    if !session.trim().is_empty() {
        url.push_str("&session=");
        url.push_str(&urlencode(session.trim()));
    }
    url
}

/// 积分快照地址：带 `?token=<PIN>` 一次性过鉴权，与 artifacts_url 同构。
fn credits_url(base: &str, pin: &str) -> String {
    format!("{}{}?token={}", base.trim_end_matches('/'), CREDITS_PATH, urlencode(pin.trim()))
}

/// 从手机上报的一批隧道里找出这台电脑自己那条；没配地址或没上报就用空状态。
fn tailcat_state_for(states: &[line::TailcatState], address: &str) -> line::TailcatState {
    let want = address.trim();
    if want.is_empty() {
        return line::TailcatState::default();
    }
    states.iter().find(|t| t.address.trim() == want)
        .cloned()
        .unwrap_or_default()
}

/// 把 Kotlin 上报的一批隧道状态合并进共享状态：同 address 的替换，其余保留。
/// 空 address 的未连接状态不占条目（清掉该地址时用 connected=false 带 address 上报）。
fn merge_tailcat_states(states: &mut Vec<line::TailcatState>, incoming: Vec<line::TailcatState>) {
    for state in incoming {
        let key = state.address.trim();
        if key.is_empty() {
            continue;
        }
        if let Some(old) = states.iter_mut().find(|s| s.address.trim() == key) {
            *old = state;
        } else {
            states.push(state);
        }
    }
}

/// 把一条隧道的回环口归给地址匹配的电脑。
///
/// 多隧道并行时，每个 address 对应各自 `ServerSocket(0)` 的端口。地址空/没连/
/// 端口为 0 都不算就绪，避免串台——宁可这条线不通，也不能拿别的电脑的口去拉流。
fn resolve_tailcat_base(tailcat: &line::TailcatState, address: &str) -> Option<String> {
    let want = address.trim();
    let got = tailcat.address.trim();
    if want.is_empty() || got.is_empty() || want != got {
        return None;
    }
    (tailcat.connected && tailcat.local_port > 0)
        .then(|| format!("http://127.0.0.1:{}", tailcat.local_port))
}

/// 这轮该走哪条线拉快照：内网优先（快、不花流量），否则公网；都不在线就不拉。
fn sessions_line(server: &Server, status: Option<&LineStatus>) -> Option<(&'static str, String, String)> {
    let st = status?;
    // 按 LineId::PREFERENCE 取第一条通的：内网 → Tailcat → 中转。
    if st.lan_ok && !server.lan_url.trim().is_empty() && !server.lan_pin.trim().is_empty() {
        return Some(("lan", server.lan_url.clone(), server.lan_pin.clone()));
    }
    if st.tailcat_ok && !st.tailcat_base.trim().is_empty() {
        return Some(("tailcat", st.tailcat_base.clone(), server.wan_pin.clone()));
    }
    if st.wan_ok && !server.wan_url.trim().is_empty() && !server.wan_pin.trim().is_empty() {
        return Some(("relay", server.wan_url.clone(), server.wan_pin.clone()));
    }
    None
}

/// 拉一台机器会话时要试的线路，按可能性排序。
///
/// 抽屉要「一次显示所有能连上的电脑」，所以不能只看缓存里的探测结论：
/// 某台机器还没探过（或上次探测失败但这次其实通了）时，照样按内网 → 公网的顺序试一遍，
/// 哪条先拉到就用哪条。缓存结论只用来决定先试哪条，不用来决定「能不能拉」。
fn sessions_candidates(server: &Server, status: Option<&LineStatus>) -> Vec<(&'static str, String, String)> {
    let lan = || {
        (!server.lan_url.trim().is_empty() && !server.lan_pin.trim().is_empty())
            .then(|| ("lan", server.lan_url.clone(), server.lan_pin.clone()))
    };
    let wan = || {
        (!server.wan_url.trim().is_empty() && !server.wan_pin.trim().is_empty())
            .then(|| ("relay", server.wan_url.clone(), server.wan_pin.clone()))
    };
    // 第三条线：Tailcat 的回环入口在探测状态里，不在地址簿里。
    let tailcat = || {
        status
            .filter(|s| !s.tailcat_base.trim().is_empty())
            .map(|s| ("tailcat", s.tailcat_base.clone(), server.wan_pin.clone()))
    };
    let mut out: Vec<(&'static str, String, String)> = Vec::new();
    let mut push = |item: Option<(&'static str, String, String)>| {
        if let Some(it) = item {
            if !out.iter().any(|e| e.0 == it.0) {
                out.push(it);
            }
        }
    };
    // 按 LineId::PREFERENCE 排序：内网 → Tailcat → 中转。
    // 通的排前面（没探过时 lan 优先），但顺序骨架固定，避免候选顺序乱跳。
    let lan_first = status.map(|s| s.lan_ok || (!s.wan_ok && !s.tailcat_ok)).unwrap_or(true);
    if lan_first {
        push(lan());
        push(tailcat());
        push(wan());
    } else {
        push(tailcat());
        push(wan());
        push(lan());
    }
    out
}

/// 把这一轮的在线快照记进缓存，返回「缓存真的变了」（变了才写盘）。
///
/// 三条约定：只记 `online == true` 的（离线那格的 workspaces 是回填的旧缓存，
/// 记它会刷新时间戳，让「上次读到」变成假话）；内容没变不刷新 `at`（否则每 10 秒
/// 白写一次盘）；地址簿里删掉的机器要清掉，不在抽屉里留幽灵。
fn remember_workspaces(
    cache: &mut HashMap<String, CachedWorkspaces>,
    payload: &serde_json::Value,
    at: u64,
) -> bool {
    let Some(servers) = payload.get("servers").and_then(|v| v.as_array()) else {
        return false;
    };
    let ids: Vec<&str> = servers
        .iter()
        .filter_map(|e| e.get("id").and_then(|v| v.as_str()))
        .collect();
    let before = cache.len();
    cache.retain(|id, _| ids.contains(&id.as_str()));
    let mut changed = cache.len() != before;
    for entry in servers {
        if entry.get("online") != Some(&serde_json::Value::Bool(true)) {
            continue;
        }
        let Some(id) = entry.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        let workspaces = entry
            .get("workspaces")
            .cloned()
            .unwrap_or_else(|| serde_json::json!([]));
        if cache.get(id).is_some_and(|c| c.workspaces == workspaces) {
            continue;
        }
        cache.insert(id.to_string(), CachedWorkspaces { at, workspaces });
        changed = true;
    }
    changed
}

/// 缓存文件的内容：坏文件（手改、截断）当作没有缓存，不能让 App 起不来。
fn parse_sessions_cache(raw: &str) -> HashMap<String, CachedWorkspaces> {
    serde_json::from_str(raw).unwrap_or_default()
}

fn sessions_cache_path(app: &AppHandle) -> Result<PathBuf, String> {
    let mut p = store_path(app)?;
    p.set_file_name("sessions-cache.json");
    Ok(p)
}

fn load_sessions_cache(app: &AppHandle) -> HashMap<String, CachedWorkspaces> {
    let Ok(p) = sessions_cache_path(app) else { return HashMap::new() };
    let Ok(raw) = std::fs::read_to_string(&p) else { return HashMap::new() };
    parse_sessions_cache(&raw)
}

fn write_sessions_cache(
    app: &AppHandle,
    cache: &HashMap<String, CachedWorkspaces>,
) -> Result<(), String> {
    let p = sessions_cache_path(app)?;
    let body = serde_json::to_string_pretty(cache).map_err(|e| e.to_string())?;
    std::fs::write(&p, body).map_err(|e| generated::i18n::t("写会话缓存失败：{e}", &[("e", &e.to_string())]))?;
    // 里面有项目路径与会话标题：仅本用户可读（与地址簿同一惯例）。
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/// 积分缓存文件。与 sessions-cache.json 同目录，权限同样只给本用户。
fn credits_cache_path(app: &AppHandle) -> Result<PathBuf, String> {
    let mut p = store_path(app)?;
    p.set_file_name("credits-cache.json");
    Ok(p)
}

/// 坏文件当没有缓存：截断 JSON、空数组、只有错误行都不认。
fn parse_credits_cache(raw: &str) -> Option<serde_json::Value> {
    let mut v: serde_json::Value = serde_json::from_str(raw).ok()?;
    let has_snapshot = v
        .get("servers")?
        .as_array()?
        .iter()
        .any(|row| {
            row.get("snapshot").map(|s| s.is_object()).unwrap_or(false)
                && row.get("error").and_then(|e| e.as_str()).map(|e| e.is_empty()).unwrap_or(true)
        });
    if !has_snapshot { return None; }
    if let Some(obj) = v.as_object_mut() {
        obj.insert("loading".to_string(), serde_json::Value::Bool(false));
    }
    Some(v)
}

fn load_credits_cache(app: &AppHandle) -> serde_json::Value {
    let empty = || serde_json::json!({ "at": 0, "loading": false, "servers": [] });
    let Ok(p) = credits_cache_path(app) else { return empty() };
    let Ok(raw) = std::fs::read_to_string(&p) else { return empty() };
    parse_credits_cache(&raw).unwrap_or_else(empty)
}

fn write_credits_cache(app: &AppHandle, payload: &serde_json::Value) -> Result<(), String> {
    let p = credits_cache_path(app)?;
    let body = serde_json::to_string_pretty(payload).map_err(|e| e.to_string())?;
    std::fs::write(&p, body).map_err(|e| generated::i18n::t("写积分缓存失败：{e}", &[("e", &e.to_string())]))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/// 只落含真实快照且那行没错误的载荷，避免把一次失败钉在下次冷启动。
fn credits_cache_worth_saving(payload: &serde_json::Value) -> bool {
    payload
        .get("servers")
        .and_then(|v| v.as_array())
        .map(|rows| rows.iter().any(|row| {
            row.get("snapshot").map(|s| s.is_object()).unwrap_or(false)
                && row.get("error").and_then(|e| e.as_str()).map(|e| e.is_empty()).unwrap_or(true)
        }))
        .unwrap_or(false)
}

/// 单台机器的一格：离线时带上原因与上一次的工作区，抽屉据此画横幅而不是清空列表。
///
/// 回填的内容打 `stale` / `staleAt`：渲染端据此灰显并说明「这是上次读到的」，
/// 而不是把它当成当前状态。从没成功过的机器没有缓存，也就不标 stale。
fn session_entry_json(
    server: &Server,
    channel: Option<(&'static str, String, String)>,
    snapshot: Option<serde_json::Value>,
    cached: Option<&CachedWorkspaces>,
    error: Option<String>,
) -> serde_json::Value {
    let workspaces = snapshot
        .as_ref()
        .and_then(|s| s.get("workspaces"))
        .or_else(|| cached.map(|c| &c.workspaces))
        .cloned()
        .unwrap_or_else(|| serde_json::json!([]));
    let stale_at = if snapshot.is_none() && workspaces.as_array().is_some_and(|a| !a.is_empty()) {
        cached.map(|c| c.at)
    } else {
        None
    };
    let mut entry = serde_json::json!({
        "id": server.id,
        "name": server.name,
        "channel": channel.as_ref().map(|(c, _, _)| *c).unwrap_or(""),
        // 「离线」只看这一轮有没有拿到快照：有缓存内容也算离线，界面必须提示。
        "online": snapshot.is_some(),
        "workspaces": workspaces,
    });
    // 这台电脑是谁：platform 决定抽屉/顶栏画 mac 还是 win 图标，
    // notify 是该机插件「任务通知」开关的当前值（设置页那一行直接用）。
    if !server.platform.trim().is_empty() {
        entry["platform"] = serde_json::Value::String(server.platform.trim().to_string());
    }
    if let Some(host) = snapshot.as_ref().and_then(|s| s.get("host")) {
        if entry.get("platform").is_none() {
            if let Some(platform) = host.get("platform").and_then(|v| v.as_str()) {
                entry["platform"] = serde_json::Value::String(platform.to_string());
            }
        }
        if let Some(notify) = host.get("notifyEnabled").and_then(|v| v.as_bool()) {
            entry["notify"] = serde_json::Value::Bool(notify);
        }
        // 逐类型开关（ask/plan/approval/done/error）也随快照带给原生设置页回显。
        // host.notifyKinds 是插件下发的 {kind: bool}，缺项由插件侧 notifyKinds() 补成全开。
        if let Some(kinds) = host.get("notifyKinds").filter(|v| v.is_object()) {
            entry["notifyKinds"] = kinds.clone();
        }
    }
    if let Some(at) = stale_at {
        entry["stale"] = serde_json::Value::Bool(true);
        entry["staleAt"] = serde_json::json!(at);
    }
    if let Some(err) = error {
        entry["error"] = serde_json::Value::String(err);
    }
    entry
}

/// 平台名归一：抽屉和顶栏只用这一套图标。
fn platform_icon(platform: &str) -> &'static str {
    match platform {
        "darwin" => "mac",
        "win32" => "win",
        "linux" => "linux",
        _ => "unknown",
    }
}

/// 把快照里学到的系统名写回地址簿条目。
///
/// 地址簿是「这台电脑是什么系统」的唯一家：在线时快照的 `host.platform` 只是
/// 当时的读数，机器一离线就拿不到快照，图标只能靠地址簿里这一份。
/// 返回是否真的变了（没变不写盘）。
fn adopt_platform(servers: &mut [Server], id: &str, platform: &str) -> bool {
    let platform = platform.trim();
    if platform.is_empty() {
        return false;
    }
    let Some(server) = servers.iter_mut().find(|s| s.id == id) else {
        return false;
    };
    if server.platform.trim() == platform {
        return false;
    }
    server.platform = platform.to_string();
    true
}

/// 网页设置页保存时载荷里没有 `platform`：空值不能覆盖已经学到的系统名，
/// 否则改一次密码图标就打回方框。显式给了值（导入地址簿）才按给的存。
fn keep_learned_platform(incoming: &mut Server, existing: &Server) {
    if incoming.platform.trim().is_empty() {
        incoming.platform = existing.platform.clone();
    }
}

/// 项目列表里有没有这条会话（快照与落盘缓存同一套形状）。纯函数，便于单测。
fn workspaces_contain_session(workspaces: &serde_json::Value, session_id: &str) -> bool {
    let Some(list) = workspaces.as_array() else { return false };
    list.iter().any(|ws| {
        ws.get("sessions")
            .and_then(|v| v.as_array())
            .is_some_and(|ss| {
                ss.iter()
                    .any(|s| s.get("id").and_then(|v| v.as_str()) == Some(session_id))
            })
    })
}

/// 这条会话属于哪台机器。nav_target 是「当前打开哪台电脑的哪个会话」的权威；
/// 会话快照与落盘缓存是兜底（页面刚加载、nav 还没写全时）。
///
/// 认不出归属就返回空：底栏宁可保持原样，也不能拿另一台机器的空投影冒充 0 个任务。
/// 两台机器恰好有同 id 会话时按 nav_target → 快照 → 缓存的顺序都试，顺序固定可复现。
fn live_owner_ids(st: &AppState, session_id: &str) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    let mut push = |id: &str| {
        if !id.trim().is_empty() && !ids.iter().any(|x| x == id) {
            ids.push(id.to_string());
        }
    };
    if let Some(t) = &st.nav_target {
        if t.session_id == session_id {
            push(&t.server_id);
        }
    }
    if let Some(entries) = st.sessions_snapshot.get("servers").and_then(|v| v.as_array()) {
        for entry in entries {
            let Some(id) = entry.get("id").and_then(|v| v.as_str()) else { continue };
            if entry.get("workspaces").is_some_and(|w| workspaces_contain_session(w, session_id)) {
                push(id);
            }
        }
    }
    for (id, cached) in &st.session_cache {
        if workspaces_contain_session(&cached.workspaces, session_id) {
            push(id);
        }
    }
    ids
}

/// live 回包能不能当「这条会话的真实计数」用。
/// `available:false` 是宿主读不到，`sessionId` 不符是别台的缓存，缺 todos/agents
/// 是老端点或空投影——三者都回 None，绝不把「读不到」画成 0 个任务。
fn live_counts_doc(doc: serde_json::Value, session_id: &str) -> Option<serde_json::Value> {
    let obj = doc.as_object()?;
    if obj.get("available").and_then(|v| v.as_bool()) != Some(true) {
        return None;
    }
    if obj.get("sessionId").and_then(|v| v.as_str()) != Some(session_id) {
        return None;
    }
    if !obj.get("todos").is_some_and(|v| v.is_object())
        || !obj.get("agents").is_some_and(|v| v.is_object())
    {
        return None;
    }
    Some(doc)
}

/// 读一台机器当前会话的任务/子代理计数（底栏胶囊用）。
///
/// 与 [collect_sessions] 不同，这里**不聚合全网**：底栏要的是「我现在看的这条会话
/// 有没有东西在跑」。会话必须绑到归属机器——以前按地址簿顺序拿第一条 200，
/// 会话跑在 B 上时 A 会用 200 + 空投影把它画成 0。认不出归属或回包不可信时回
/// `None`（底栏保持原样，不闪），不猜、不造零。
pub(crate) fn fetch_live_counts(shared: &Shared, session_id: &str) -> Option<serde_json::Value> {
    let sid = session_id.trim();
    if sid.is_empty() {
        return None;
    }
    let (servers, statuses, owners) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        (st.servers.clone(), st.status.clone(), live_owner_ids(&st, sid))
    };
    let agent = build_probe_agent(SESSIONS_TIMEOUT_MS);
    for owner in owners {
        let Some(server) = servers.iter().find(|s| s.id == owner) else { continue };
        for (channel, base, pin) in sessions_candidates(server, statuses.get(&owner)) {
            let url = format!(
                "{}{}?session={}&token={}",
                base.trim_end_matches('/'),
                LIVE_PATH,
                urlencode(sid),
                urlencode(pin.trim())
            );
            let Ok(res) = app_tagged(agent.get(&url)).call() else { continue };
            if res.status() >= 400 {
                // 401/429 说明这条线要密码或被锁：换下一条线试，别在这里停下。
                continue;
            }
            let Ok(body) = res.into_string() else { continue };
            let Ok(doc) = serde_json::from_str::<serde_json::Value>(&body) else { continue };
            let Some(mut doc) = live_counts_doc(doc, sid) else { continue };
            if let Some(obj) = doc.as_object_mut() {
                // 带上是哪条线回的：底栏目前不用，排障时能一眼看出走的哪条。
                obj.insert("channel".to_string(), serde_json::Value::String(channel.to_string()));
            }
            return Some(doc);
        }
    }
    None
}
/// 拉一台机器的快照（阻塞；调用方在后台线程里跑）。
fn fetch_sessions(channel: &str, base: &str, pin: &str, timeout_ms: u64) -> Result<serde_json::Value, (u16, String)> {
    // 线路名只从 LineId 取：以前按 lan/else 二分，relay 与 tailcat 都被叫成「公网」。
    let line = line_label(line::LineId::parse(channel));
    // ureq 的 .timeout() 管不到 getaddrinfo。手机在弱网或 mDNS 卡住时，系统解析器
    // 能把一次会话读取拖到半分钟——正是抽屉里「内网 1/2 已 28 秒」的来源。
    // 探测路径已有有界解析，取数也必须走同一条，否则最坏耗时仍无上限。
    if let Some((host, port)) = host_port_of(base) {
        let literal = host.parse::<std::net::IpAddr>().is_ok();
        if !literal
            && !host.eq_ignore_ascii_case("localhost")
            && resolve_bounded(&host, port, timeout_ms.min(PROBE_TIMEOUT_DNS_MS)).is_none()
        {
            return Err((0, generated::i18n::t("{line} 线路域名解析超时", &[("line", &line)])));
        }
    }
    let agent = build_probe_agent(timeout_ms);
    // 带 x-dsh-pocket-app 只标明请求来自 App，不参与限速判断：`?token=` 一律算一次
    // 密码尝试。PIN 过期时靠下面的 401/429 进 session_auth_hold 冷却，不再打网络。
    let res = app_tagged(agent.get(&sessions_url(base, pin)))
        .call()
        .map_err(|e| fetch_call_error(e, timeout_ms))?;
    let code = res.status();
    // 404 是个特殊信号：线路是通的，但这台电脑的插件还没有会话推送接口（版本旧）。
    // 说清楚比让用户以为「没会话」有用——升级插件后抽屉里才会出现它。
    if code == 404 {
        return Err((404, generated::i18n::t(
            "{line} 线路通了，但这台电脑的插件还没有会话推送接口；把它的 dsh-pocket 插件升级到 0.3.63 以上",
            &[("line", &line)],
        )));
    }
    // 401/429：密码不对，或者刚被代理的限速锁住。调用方要据此进入冷却，
    // 否则后台轮询会一直拿错密码去试，把 IP 锁死在「尝试次数过多」上。
    if code == 401 || code == 403 || code == 429 {
        return Err((code, generated::i18n::t("{line} 线路要求密码：密码可能已更新，或被多次尝试临时锁定", &[("line", &line)])));
    }
    if code >= 400 {
        return Err((code, generated::i18n::t("{line} 线路回了 {code}", &[("line", &line), ("code", &code.to_string())])));
    }
    let body = res.into_string().map_err(|e| (0, generated::i18n::t("读快照失败：{e}", &[("e", &e.to_string())])))?;
    serde_json::from_str(&body).map_err(|e| (0, generated::i18n::t("快照不是合法 JSON：{e}", &[("e", &e.to_string())])))
}

/// 一条线路的读取进度：只报「正试哪台机器的哪条线」，不猜这条线通不通。
fn session_read_progress(server: &Server, channel: &str, index: usize, total: usize) -> serde_json::Value {
    serde_json::json!({
        "id": server.id,
        "name": server.name,
        "channel": channel,
        "label": line_label(line::LineId::parse(channel)),
        "index": index,
        "total": total,
        "phase": "reading",
    })
}

/// 拉一台机器的快照。机器之间并行，机器内部仍按内网 → Tailcat → 中转逐条试：
/// 同时打两条线会让弱网下的流量翻倍，而且「内网通了就别走公网」的判据也失效。
/// 返回这一轮新发现的密码冷却项，由聚合方统一写回状态。
fn collect_server_entry(
    server: &Server,
    status: Option<&LineStatus>,
    holds: &HashMap<String, Instant>,
    lan_capable: bool,
    cached: Option<&CachedWorkspaces>,
    now: Instant,
    on_progress: &impl Fn(&serde_json::Value),
) -> (serde_json::Value, Vec<(String, Instant)>) {
    let line = sessions_line(server, status);
    let mut hold_until = Vec::new();
    // 冷却期内不碰这台：继续拿同一个错密码去试，只会让限速锁一直续期。
    if let Some(until) = holds.get(&server.id).filter(|until| **until > now) {
        let left = (*until - now).as_secs().max(1);
        return (
            session_entry_json(
                server,
                line,
                None,
                cached,
                Some(generated::i18n::t("密码不对或刚被临时锁定，{left} 秒后自动重试；也可以现在在设置里改掉密码", &[("left", &left.to_string())])),
            ),
            hold_until,
        );
    }
    // 手机明确没连 Wi-Fi 时不试内网：每条内网线都要等满超时，
    // 而结果注定不通，纯浪费射频（和探测那边 `lan_capable` 同一个判断）。
    let mut candidates = sessions_candidates(server, status);
    if !lan_capable {
        candidates.retain(|c| c.0 != "lan");
    }
    if candidates.is_empty() {
        return (session_entry_json(server, None, None, cached, None), hold_until);
    }
    // 逐条线试：一条拉到就停（抽屉要的是「能连上的都显示出来」，
    // 不是「等探测结论说通了才去拉」——那会让没探测过的机器永远空白）。
    let mut last_err: Option<String> = None;
    crate::native_log::log(format!(
        "拉会话 {} 线={} 内网开关={}",
        server.name,
        candidates.len(),
        lan_capable
    ));
    let total = candidates.len();
    for (index, (channel, base, pin)) in candidates.into_iter().enumerate() {
        // 单台总预算：这一台卡住时不能让另一台一直等。剩余时间不够就不再开新线路。
        let used = now.elapsed().as_millis() as u64;
        let remaining = SESSION_MACHINE_BUDGET_MS.saturating_sub(used);
        if remaining == 0 {
            break;
        }
        let timeout_ms = SESSIONS_TIMEOUT_MS.min(remaining);
        on_progress(&session_read_progress(server, channel, index + 1, total));
        match fetch_sessions(channel, &base, &pin, timeout_ms) {
            Ok(snapshot) => {
                on_progress(&serde_json::json!({ "id": server.id, "phase": "done" }));
                return (
                    session_entry_json(server, Some((channel, base, pin)), Some(snapshot), cached, None),
                    hold_until,
                );
            }
            Err((code, err)) => {
                crate::native_log::log(format!(
                    "拉会话失败 {name} {channel} {base} -> {code} {err}",
                    name = server.name
                ));
                if matches!(code, 401 | 403 | 429) {
                    hold_until.push((server.id.clone(), now + SESSION_AUTH_HOLD));
                }
                last_err = Some(err);
            }
        }
    }
    on_progress(&serde_json::json!({ "id": server.id, "phase": "done" }));
    (session_entry_json(server, line, None, cached, last_err), hold_until)
}

/// 给快照每行补上当前线路读数。抽出来是为了缓存底稿与逐台更新共用同一套口径。
fn apply_session_line_meta(entries: &mut [serde_json::Value], statuses: &HashMap<String, LineStatus>) {
    for entry in entries {
        let st = statuses.get(entry["id"].as_str().unwrap_or(""));
        let line = entry["channel"].as_str().and_then(line::LineId::parse);
        let active = match (st, line) {
            (Some(s), Some(l)) if s.ok_for(l) && s.ms_for(l) > 0 => s.ms_for(l),
            _ => 0,
        };
        entry["lanMs"] = serde_json::json!(st.map(|s| if s.lan_ok && s.lan_ms > 0 { s.lan_ms } else { 0 }).unwrap_or(0));
        entry["wanMs"] = serde_json::json!(st.map(|s| if s.wan_ok && s.wan_ms > 0 { s.wan_ms } else { 0 }).unwrap_or(0));
        entry["tailcatMs"] = serde_json::json!(st.map(|s| if s.tailcat_ok && s.tailcat_ms > 0 { s.tailcat_ms } else { 0 }).unwrap_or(0));
        entry["lineLabel"] = serde_json::json!(line.map_or_else(String::new, |l| l.label()));
        entry["switching"] = serde_json::json!(st.map(|s| s.switching).unwrap_or(false));
        if active > 0 {
            entry["ms"] = serde_json::json!(active);
        }
    }
}

/// 重启后立刻能画的那一份：每台机器都用落盘缓存回填，标成离线/陈旧。
/// 网络读取还在后台跑，列表先出来——两台机器互不干扰的第一步。
fn cached_sessions_payload(shared: &Shared) -> serde_json::Value {
    let (servers, cached, statuses) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        (st.servers.clone(), st.session_cache.clone(), st.status.clone())
    };
    let mut entries: Vec<serde_json::Value> = servers
        .iter()
        .map(|s| session_entry_json(s, None, None, cached.get(&s.id), None))
        .collect();
    apply_session_line_meta(&mut entries, &statuses);
    serde_json::json!({ "at": now_ms(), "pending": true, "servers": entries })
}

/// 逐台拉取：一台完成就回调一次，不等最慢那台。
/// 机器之间并行，机内仍按内网 → Tailcat → 中转逐条试。
fn collect_sessions_streaming(
    shared: &Shared,
    on_progress: impl Fn(&serde_json::Value) + Sync,
    mut on_entry: impl FnMut(&serde_json::Value),
) -> serde_json::Value {
    let (servers, statuses, lan_capable, holds, cached) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        let cached = st.session_cache.clone();
        (
            st.servers.clone(),
            st.status.clone(),
            lan_capable_now(&st),
            st.session_auth_hold.clone(),
            cached,
        )
    };
    let now = Instant::now();
    let (tx, rx) = std::sync::mpsc::channel();
    let mut slots: Vec<Option<serde_json::Value>> = (0..servers.len()).map(|_| None).collect();
    let mut hold_until: Vec<(String, Instant)> = Vec::new();
    std::thread::scope(|scope| {
        for (index, server) in servers.iter().enumerate() {
            let tx = tx.clone();
            let status = statuses.get(&server.id);
            let cached = cached.get(&server.id);
            let holds = &holds;
            let on_progress = &on_progress;
            scope.spawn(move || {
                let result = collect_server_entry(server, status, holds, lan_capable, cached, now, on_progress);
                let _ = tx.send((index, result));
            });
        }
        drop(tx);
        // 接收放在 scope 内：一台回包就推一台，不等其他机器跑完。
        for _ in 0..servers.len() {
            match rx.recv() {
                Ok((index, (entry, holds))) => {
                    on_entry(&entry);
                    slots[index] = Some(entry);
                    hold_until.extend(holds);
                }
                Err(_) => break, // 线程全没了，剩下的按缓存兜底
            }
        }
    });
    if !hold_until.is_empty() {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        for (id, until) in hold_until {
            st.session_auth_hold.insert(id, until);
        }
    }
    let mut entries = Vec::with_capacity(servers.len());
    for (index, server) in servers.iter().enumerate() {
        entries.push(slots[index].take().unwrap_or_else(|| {
            session_entry_json(server, None, None, cached.get(&server.id), None)
        }));
    }
    apply_session_line_meta(&mut entries, &statuses);
    serde_json::json!({ "at": now_ms(), "pending": false, "servers": entries })
}

/// 普通聚合：测试与桌面端用，不推中间快照。
fn collect_sessions_with(
    shared: &Shared,
    on_progress: impl Fn(&serde_json::Value) + Sync,
) -> serde_json::Value {
    collect_sessions_streaming(shared, on_progress, |_| {})
}

/// 无回调版本：测试与只取数的调用点用它，行为与原来一致。
fn collect_sessions(shared: &Shared) -> serde_json::Value {
    collect_sessions_with(shared, |_| {})
}

/// 真 diff 用的签名：去掉每轮都变的 `at`，只比 servers 内容。
/// 用 `at: now_ms()` 的整串比「变了才发」会恒真，本地页因此被无条件重画。
fn sessions_signature(payload: &serde_json::Value) -> String {
    let mut v = payload.clone();
    if let Some(obj) = v.as_object_mut() {
        obj.remove("at");
    }
    v.to_string()
}

/// 远程页抽屉没有 Tauri IPC：把全量快照 eval 进 `window.__pocketSessions`，
/// 立面的 setter 接住就重画。与 `push_update_info` 同一套补推范式。
fn push_sessions_snapshot(app: &AppHandle, payload: &serde_json::Value) {
    let lit = serde_json::to_string(payload).unwrap_or_else(|_| "null".to_string());
    let js = format!("window.__pocketSessions = {lit};");
    #[cfg(desktop)]
    {
        if let Some(window) = app.get_window("main") {
            for webview in window.webviews() {
                let _ = webview.eval(&js);
            }
        } else {
            for webview in app.webview_windows().values() {
                let _ = webview.eval(&js);
            }
        }
    }
    #[cfg(mobile)]
    {
        if let Some(webview) = app.get_webview("main") {
            let _ = webview.eval(&js);
        }
    }
}

/// 把这一轮快照里学到的系统名写回地址簿。
///
/// 只在真的变了时落盘：正常轮询每几秒一轮，每次都写会把 settings.json 磨穿。
/// `payload` 里的 `platform` 已按「地址簿优先、否则快照 host.platform」解析好。
fn learn_platforms(app: &AppHandle, shared: &Shared, payload: &serde_json::Value) {
    let changed = {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        let mut changed = false;
        if let Some(entries) = payload.get("servers").and_then(|v| v.as_array()) {
            for entry in entries {
                let (Some(id), Some(platform)) = (
                    entry.get("id").and_then(|v| v.as_str()),
                    entry.get("platform").and_then(|v| v.as_str()),
                ) else {
                    continue;
                };
                changed |= adopt_platform(&mut st.servers, id, platform);
            }
        }
        changed.then(|| st.servers.clone())
    };
    let Some(servers) = changed else { return };
    if let Err(e) = write_servers(app, &servers) {
        crate::native_log::log(format!("平台名写回地址簿失败：{e}"));
    }
}

/// 当前快照还没有任何机器条目，才算冷启动。
/// 后台重算不能再走逐台中间态，否则每轮都把离线横幅撤掉再画回来。
fn sessions_snapshot_is_empty(payload: &serde_json::Value) -> bool {
    payload
        .get("servers")
        .and_then(|v| v.as_array())
        .map_or(true, |a| a.is_empty())
}

/// 按签名去重后推一份快照。缓存底稿、逐台中间态与最终快照都走这里。
fn publish_snapshot(app: &AppHandle, shared: &Shared, payload: &serde_json::Value) -> bool {
    let changed = {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        let changed = sessions_signature(payload) != sessions_signature(&st.sessions_snapshot);
        if changed {
            st.sessions_snapshot = payload.clone();
        }
        changed
    };
    if !changed {
        return false;
    }
    shell_api::shell_emit(crate::shell_config::event::KIND_SESSIONS, payload);
    push_sessions_snapshot(app, payload);
  true
}

/// SSE 帧的强类型表示。只有 patch 携带状态；snapshot / signal 只唤醒全量重拉。
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum SessionsFrame {
  Snapshot,
  Signal,
  Patch { rev: u64, op: String, id: String, workspace_id: String, row: serde_json::Value },
}

/// 一条单会话权威补丁。server_id 由 SSE 连接上下文绑定，插件不必知道自己属于哪台电脑。
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct SessionsPatch {
  pub server_id: String,
  pub workspace_id: String,
  pub session_id: String,
  pub rev: u64,
  pub op: String,
  pub row: serde_json::Value,
}

/// 增量解析 SSE 缓冲。心跳与 retry 不返回帧，绝不唤醒重算；半帧留在 buf 等下一包。
pub(crate) fn parse_sessions_frames(buf: &mut String, chunk: &str) -> Vec<SessionsFrame> {
  buf.push_str(&chunk.replace("\r\n", "\n"));
  let mut out = Vec::new();
  while let Some(pos) = buf.find("\n\n") {
    let raw: String = buf.drain(..pos + 2).collect();
    let mut event = "";
    let mut data = "";
    for line in raw.lines() {
      if let Some(v) = line.strip_prefix("event:") { event = v.trim(); }
      else if let Some(v) = line.strip_prefix("data:") { data = v.trim(); }
    }
    match event {
      SESSIONS_FRAME_SNAPSHOT => out.push(SessionsFrame::Snapshot),
      SESSIONS_FRAME_SIGNAL => out.push(SessionsFrame::Signal),
      SESSIONS_FRAME_PATCH => {
        let Ok(value) = serde_json::from_str::<serde_json::Value>(data) else { continue };
        let rev = value.get("rev").and_then(serde_json::Value::as_u64).unwrap_or(0);
        let op = value.get("op").and_then(serde_json::Value::as_str).unwrap_or("").to_string();
        let id = value.get("id").and_then(serde_json::Value::as_str).unwrap_or("").to_string();
        let ws = value.get("workspaceId").and_then(serde_json::Value::as_str).unwrap_or("").to_string();
        let row = value.get("row").cloned().unwrap_or(serde_json::Value::Null);
        if !id.is_empty() && op == "upsert" && row.is_object() {
          out.push(SessionsFrame::Patch { rev, op, id, workspace_id: ws, row });
        }
      }
      _ => {}
    }
  }
  out
}

/// rev 只向前走。插件重启后首帧 snapshot 会把这台机器的版本表清零。
pub(crate) fn should_accept_sessions_rev(last: u64, incoming: u64) -> bool {
  incoming > last
}

/// 快照还没拉到这台机器时先补一个空条目，用户动作不该因为聚合还没回来就白丢。
pub(crate) fn ensure_sessions_patch_server(
  snapshot: &mut serde_json::Value, server_id: &str, name: &str,
) -> bool {
  if !snapshot.get("servers").is_some_and(serde_json::Value::is_array) {
    snapshot["servers"] = serde_json::json!([]);
  }
  let servers = snapshot["servers"].as_array_mut().expect("刚写入数组");
  if servers.iter().any(|s| s.get("id").and_then(serde_json::Value::as_str) == Some(server_id)) {
    return false;
  }
  servers.push(serde_json::json!({
    "id": server_id, "name": name, "online": true, "workspaces": []
  }));
  true
}
/// 把补丁应用到聚合快照。纯函数，不碰全局状态，便于钉住「只动一行」。
pub(crate) fn apply_sessions_patch_to_snapshot(
  snapshot: &mut serde_json::Value,
  patch: &SessionsPatch,
) -> bool {
  let Some(servers) = snapshot.get_mut("servers").and_then(serde_json::Value::as_array_mut) else {
    return false;
  };
  let Some(server) = servers.iter_mut().find(|s| {
    s.get("id").and_then(serde_json::Value::as_str) == Some(patch.server_id.as_str())
  }) else { return false };
  let Some(workspaces) = server.get_mut("workspaces").and_then(serde_json::Value::as_array_mut) else {
    return false;
  };
  let found = workspaces.iter().position(|ws| {
    ws.get("id").and_then(serde_json::Value::as_str) == Some(patch.workspace_id.as_str())
      || ws.get("path").and_then(serde_json::Value::as_str) == Some(patch.workspace_id.as_str())
  });
  if patch.op == "remove" {
    let Some(index) = found else { return false };
    let Some(rows) = workspaces[index].get_mut("sessions").and_then(serde_json::Value::as_array_mut) else {
      return false;
    };
    let Some(pos) = rows.iter().position(|r| {
      r.get("id").and_then(serde_json::Value::as_str) == Some(patch.session_id.as_str())
    }) else { return false };
    rows.remove(pos);
    return true;
  }
  let mut row = patch.row.clone();
  if row.get("id").and_then(serde_json::Value::as_str) != Some(patch.session_id.as_str()) {
    row["id"] = serde_json::json!(patch.session_id);
  }
  let index = found.unwrap_or_else(|| {
    workspaces.push(serde_json::json!({
      "id": patch.workspace_id, "path": "", "title": "", "sessions": []
    }));
    workspaces.len() - 1
  });
  let Some(rows) = workspaces[index].get_mut("sessions").and_then(serde_json::Value::as_array_mut) else {
    return false;
  };
  if let Some(pos) = rows.iter().position(|r| {
    r.get("id").and_then(serde_json::Value::as_str) == Some(patch.session_id.as_str())
  }) {
    if rows[pos] == row { return false; }
    rows[pos] = row;
  } else {
    rows.push(row);
  }
  true
}

/// 新建会话回包补推的行。字段与插件 rowOf 同形状，Kotlin 直接按 id 合并。
pub(crate) fn new_session_patch_row(
  id: &str, workspace_id: &str, title: &str, at: u64,
) -> SessionsPatch {
  let stamp = if at == 0 { now_ms() } else { at };
  let row = serde_json::json!({
    "id": id, "title": title, "untitled": title.is_empty(),
    "displayTitle": title, "blank": false, "updatedAt": stamp,
    "promptAt": stamp, "turnAt": stamp, "running": true,
    "waiting": "", "waitKind": "", "error": "", "planActive": false,
    "agentAvailable": false, "model": serde_json::Value::Null,
    "tasks": serde_json::Value::Null, "agents": serde_json::Value::Null,
  });
  SessionsPatch {
    server_id: String::new(), workspace_id: workspace_id.to_string(),
    session_id: id.to_string(), rev: 0, op: "upsert".to_string(), row,
  }
}

/// 补丁唯一应用出口：去重、改快照、写缓存、推 Kotlin 与桌面立面。
fn emit_sessions_patch(app: &AppHandle, shared: &Shared, patch: SessionsPatch) {
  let now = now_ms();
  let (next, cache) = {
    let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
    let last = st.sessions_patch_rev.get(&patch.server_id).copied().unwrap_or(0);
    if !should_accept_sessions_rev(last, patch.rev) { return; }
    let mut next = st.sessions_snapshot.clone();
    let name = st.servers.iter()
      .find(|s| s.id == patch.server_id)
      .map(|s| s.name.clone())
      .unwrap_or_default();
    ensure_sessions_patch_server(&mut next, &patch.server_id, &name);
    if !apply_sessions_patch_to_snapshot(&mut next, &patch) { return; }
    next["at"] = serde_json::json!(now);
    st.sessions_snapshot = next.clone();
    st.sessions_patch_rev.insert(patch.server_id.clone(), patch.rev);
    let dirty = remember_workspaces(&mut st.session_cache, &next, now);
    (next, dirty.then(|| st.session_cache.clone()))
  };
  if let Some(cache) = cache {
    if let Err(e) = write_sessions_cache(app, &cache) { eprintln!("写会话缓存失败：{e}"); }
  }
  push_sessions_snapshot(app, &next);
  let payload = serde_json::json!({
    "serverId": patch.server_id, "workspaceId": patch.workspace_id,
    "id": patch.session_id, "rev": patch.rev, "op": patch.op,
    "row": patch.row, "at": now,
  });
  shell_api::shell_emit(crate::shell_config::event::KIND_SESSIONSPATCH, &payload);
}

/// 聚合的唯一出口：冷启动时缓存底稿 → 逐台更新 → 最终快照；后台重算只推最终快照。
/// SSE 来帧、兜底轮询、用户点刷新、配置变更都只调它，不再各写一份 emit。
pub(crate) fn recompute_sessions(app: &AppHandle, shared: &Shared) {
    let cold = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        sessions_snapshot_is_empty(&st.sessions_snapshot)
    };
    // 只有冷启动才把本地副本先上屏并逐台推。后台每几秒一轮，中间态会让
    // 离线横幅反复撤掉又画回来，真机上就是「不刷新也一直闪」。
    if cold {
        let base = cached_sessions_payload(shared);
        publish_snapshot(app, shared, &base);
    }

    let payload = collect_sessions_streaming(
        shared,
        |ev| shell_api::shell_emit(crate::shell_config::event::KIND_SESSIONSPROGRESS, ev),
        |entry| {
            if !cold {
                return;
            }
            let mut partial = cached_sessions_payload(shared);
            if let (Some(arr), Some(id)) = (
                partial.get_mut("servers").and_then(|v| v.as_array_mut()),
                entry["id"].as_str(),
            ) {
                if let Some(slot) = arr.iter_mut().find(|e| e["id"] == id) {
                    *slot = entry.clone();
                }
            }
            publish_snapshot(app, shared, &partial);
        },
    );
    // 快照里带的系统名顺手写回地址簿：之后这台机器离线，图标还能画对。
    learn_platforms(app, shared, &payload);
    let count = payload
        .get("servers")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    let cache_to_save = {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        // 最终快照才写缓存：中间态里还有机器没读完，写进去会丢掉那台的旧数据。
        let dirty = remember_workspaces(&mut st.session_cache, &payload, now_ms());
        dirty.then(|| st.session_cache.clone())
    };
    if let Some(cache) = cache_to_save {
        if let Err(e) = write_sessions_cache(app, &cache) {
            eprintln!("写会话缓存失败：{e}");
        }
    }
    if !publish_snapshot(app, shared, &payload) {
        crate::native_log::log(format!("会话重算：内容没变（{count} 台），不重推"));
        return;
    }
    crate::native_log::log(format!("会话快照已更新：{count} 台"));
    #[cfg(desktop)]
    sync_overview(app, shared, &payload);
}

/// 后台聚合线程：等 SSE 信号或低频兜底，醒来就委托给 [`recompute_sessions`]。
/// 一次改名会连来好几帧，[`SessionsBus::signal`] 把它们合并成一次重算。
fn spawn_sessions_sync(app: AppHandle, shared: Shared) {
    let bus = shared.lock().unwrap_or_else(|e| e.into_inner()).sessions_bus.clone();
    std::thread::spawn(move || loop {
        if !shared.lock().unwrap_or_else(|e| e.into_inner()).polling_paused {
            recompute_sessions(&app, &shared);
        }
        bus.wait(Duration::from_secs(SESSIONS_SYNC_SECS));
    });
}

/// 一条 SSE 长连接跑完之后的去向。
enum StreamOutcome {
    /// 地址簿 / 网络 / 前台变了：订阅线程收线退出，管理线程按新 gen 重开。
    Stop,
    /// 404：这台机器的插件还没有推流端点。长退避，别每 3 秒猛连。
    Unsupported,
    /// 断线或读错：短退避重连。
    Broken,
}

/// 一条 SSE 连接该不该收线，抽成纯函数便于验证「gen 一变就收」。
/// 前台挂起或 gen 过期返回 Stop（管理线程按新 gen 重开）；
/// 连续 quiet 次读超时返回 Broken；否则 None 表示继续读。
#[allow(non_snake_case)]
fn shouldDropStream(polling_paused: bool, gen_changed: bool, quiet: u32) -> Option<StreamOutcome> {
    if polling_paused || gen_changed {
        return Some(StreamOutcome::Stop);
    }
    if quiet >= 1 {
        return Some(StreamOutcome::Broken);
    }
    None
}

/// 每台机器选一条当前该订的线。SSE 是长连接，不像快照聚合那样「逐条试到通为止」，
/// 所以只挑一条：内网优先，尊重 `lan_capable`，密码冷却期内的机器先不建连。
fn sessions_targets(shared: &Shared) -> Vec<(String, String, String)> {
    let (servers, statuses, lan_capable, holds) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        (st.servers.clone(), st.status.clone(), lan_capable_now(&st), st.session_auth_hold.clone())
    };
    let now = Instant::now();
    let mut out = Vec::new();
    for server in &servers {
        if let Some(until) = holds.get(&server.id) {
            if *until > now {
                continue;
            }
        }
        for (channel, base, pin) in sessions_candidates(server, statuses.get(&server.id)) {
            if channel == "lan" && !lan_capable {
                continue;
            }
            if !base.trim().is_empty() && !pin.trim().is_empty() {
                out.push((server.id.clone(), base, pin));
                break;
            }
        }
    }
    out
}

/// 一条 SSE 长连接。只读「有没有来数据」，不解析帧里的内容：
/// 主机标识、lan/wan、auth_hold 全在 [`collect_sessions`] 里算（SSOT），这里再算一份必然漂移。
/// 来一帧就 signal 一次，由 [`spawn_sessions_sync`] 合并成一次全局聚合。
fn stream_sessions(app: &AppHandle, shared: &Shared, server_id: &str, base: &str, pin: &str, gen: u64) -> StreamOutcome {
    // SSE 绝不能设整体 .timeout()：那是整个请求的截止时间，长连接几分钟后会被掐断。
    // 只设连上超时与单次读超时，靠插件每 20 秒的 `: ping` 心跳续命。
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(SESSIONS_STREAM_CONNECT_SECS))
        .timeout_read(Duration::from_secs(SESSIONS_STREAM_READ_SECS))
        .redirects(0)
        .build();
    // 每次重连都带 ?token=<PIN>：`x-dsh-pocket-app` 不参与限速判断，`?token=` 照样
    // 算一次密码尝试。PIN 过期时同一轮 401 让这台电脑进 session_auth_hold 冷却。
    // ureq 把非 2xx 作为 Err(Error::Status(code, _)) 返回，所以 404 要在 Err 分支里认，
    // 不能等 Ok 之后再判 status——那样永远走不到。
    let res = match app_tagged(agent.get(&sessions_stream_url(base, pin)))
        .set("accept", "text/event-stream")
        .call()
    {
        Ok(res) => res,
        Err(ureq::Error::Status(404, _)) => return StreamOutcome::Unsupported,
        Err(_) => return StreamOutcome::Broken,
    };
    let bus = shared.lock().unwrap_or_else(|e| e.into_inner()).sessions_bus.clone();
    let mut reader = res.into_reader();
    let mut buf = [0u8; 2048];
    let mut frames_buf = String::new();
    let mut last_rev = shared.lock().unwrap_or_else(|e| e.into_inner()).sessions_patch_rev.get(server_id).copied().unwrap_or(0);
    let mut quiet = 0u32;
    loop {
        // 每拍读之前重新判定：gen 一变（或前台挂起）就立刻收线，管理线程按新 gen 重开。
        // 读超时只累加 quiet，下一拍的 shouldDropStream 立刻收线，不给新订阅留双连窗口。
        let drop = {
            let st = shared.lock().unwrap_or_else(|e| e.into_inner());
            shouldDropStream(st.polling_paused, bus.gen() != gen, quiet)
        };
        if let Some(outcome) = drop {
            return outcome;
        }
        match reader.read(&mut buf) {
            Ok(0) => return StreamOutcome::Broken,
            Ok(n) => {
                quiet = 0;
                let text = String::from_utf8_lossy(&buf[..n]);
                for frame in parse_sessions_frames(&mut frames_buf, &text) {
                    match frame {
                        SessionsFrame::Snapshot => {
                            last_rev = 0;
                            shared.lock().unwrap_or_else(|e| e.into_inner()).sessions_patch_rev.remove(server_id);
                            bus.signal();
                        }
                        SessionsFrame::Signal => bus.signal(),
                        SessionsFrame::Patch { rev, op, id, workspace_id, row } => {
                            if should_accept_sessions_rev(last_rev, rev) {
                                emit_sessions_patch(app, shared, SessionsPatch {
                                    server_id: server_id.to_string(),
                                    workspace_id,
                                    session_id: id,
                                    rev,
                                    op,
                                    row,
                                });
                                last_rev = rev;
                            }
                        }
                    }
                }
            }
            Err(e) if matches!(e.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock) => {
                quiet += 1;
            }
            Err(_) => return StreamOutcome::Broken,
        }
    }
}

/// 一台机器一条长连接的订阅线程。断线退避重连，配置一变就收线退出。
fn subscribe_sessions(app: AppHandle, shared: Shared, bus: Arc<SessionsBus>, server_id: String, base: String, pin: String, gen: u64) {
    loop {
        // 后台挂起时收线：用户看不见时不占着一条长连接。回到前台由 bump_gen 唤醒重连。
        let paused = shared.lock().unwrap_or_else(|e| e.into_inner()).polling_paused;
        if paused || bus.gen() != gen {
            return;
        }
        match stream_sessions(&app, &shared, &server_id, &base, &pin, gen) {
            StreamOutcome::Stop => return,
            StreamOutcome::Unsupported => {
                std::thread::sleep(Duration::from_secs(SESSIONS_STREAM_OLD_PLUGIN_RETRY_SECS));
            }
            StreamOutcome::Broken => {
                std::thread::sleep(Duration::from_secs(SESSIONS_STREAM_RETRY_SECS));
            }
        }
    }
}

/// 订阅连接池管理线程：按地址簿给每台机器起一条 SSE 长连接。
/// 地址簿 / 网络 / 前台状态一变（[`SessionsBus::bump_gen`]），旧线程发现自己那条 gen
/// 过期就收线退出，这里按新状态重新起一套。增删机器、lan/wan 切换、后台挂起都走这一条路。
fn spawn_sessions_subscribers(shared: Shared, app: AppHandle) {
    let bus = shared.lock().unwrap_or_else(|e| e.into_inner()).sessions_bus.clone();
    std::thread::spawn(move || {
        let mut spawned: HashMap<String, u64> = HashMap::new();
        loop {
            let gen = bus.gen();
            if shared.lock().unwrap_or_else(|e| e.into_inner()).polling_paused {
                spawned.clear();
                bus.wait_signal(Duration::from_secs(SESSIONS_SUB_IDLE_SECS));
                continue;
            }
            let mut live: Vec<String> = Vec::new();
            for (id, base, pin) in sessions_targets(&shared) {
                live.push(id.clone());
                if spawned.get(&id) == Some(&gen) {
                    continue;
                }
                let s = shared.clone();
                let b = bus.clone();
                let a = app.clone();
                let sid = id.clone();
                std::thread::spawn(move || subscribe_sessions(a, s, b, sid, base, pin, gen));
                spawned.insert(id, gen);
            }
            // 地址簿删掉的机器：从表里摘掉，它的线程会在 gen 变化时自己退出。
            spawned.retain(|id, _| live.contains(id));
            bus.wait_signal(Duration::from_secs(SESSIONS_SUB_IDLE_SECS));
        }
    });
}

// ---------- 右侧抽屉：从每台机器的插件拉会话产物 ----------
//
// 与会话快照同构：壳只做「聚合 + 转发」。产物列表由各机器插件
// （lib/artifacts.mjs）从当前会话的 deliverables/presented + workspace/changes
// 两类事件派生并去重，壳不理解交付/改动的语义，否则两处规则迟早漂移。

/// 拉一台机器的产物快照（阻塞；调用方在后台线程里跑）。
fn fetch_artifacts(channel: &str, base: &str, pin: &str, session: &str) -> Result<serde_json::Value, (u16, String)> {
    let agent = build_probe_agent(SESSIONS_TIMEOUT_MS);
    // 带 x-dsh-pocket-app 只标明请求来自 App，不参与限速判断（见 app_tagged）。
    let res = app_tagged(agent.get(&artifacts_url(base, pin, session)))
        .call()
        .map_err(|e| fetch_call_error(e, SESSIONS_TIMEOUT_MS))?;
    let code = res.status();
    let line = line_label(line::LineId::parse(channel));
    // 旧插件没有产物端点：线路是通的，只是版本旧。说清楚比「没产物」有用。
    if code == 404 {
        return Err((404, generated::i18n::t(
            "{line} 线路通了，但这台电脑的插件没有产物端点；把 dsh-pocket 插件升级到最新版",
            &[("line", &line)],
        )));
    }
    if code == 401 || code == 403 || code == 429 {
        return Err((code, generated::i18n::t("{line} 线路要求密码：密码可能已更新，或被多次尝试临时锁定", &[("line", &line)])));
    }
    if code >= 400 {
        return Err((code, generated::i18n::t("{line} 线路回了 {code}", &[("line", &line), ("code", &code.to_string())])));
    }
    let body = res.into_string().map_err(|e| (0, generated::i18n::t("读产物快照失败：{e}", &[("e", &e.to_string())])))?;
    serde_json::from_str(&body).map_err(|e| (0, generated::i18n::t("产物快照不是合法 JSON：{e}", &[("e", &e.to_string())])))
}

/// 一台机器的产物行。快照里只取 artifacts 数组（generatedAt 每帧都变，不进 diff）。
/// sessionId 必须随行下发：签名靠它区分会话，切会话时右栏才不会拿旧快照冒充新会话。
fn artifact_entry_json(server: &Server, error: Option<String>, snapshot: Option<&serde_json::Value>, session_id: &str) -> serde_json::Value {
    let mut entry = serde_json::json!({ "id": server.id, "name": server.name });
    entry["sessionId"] = serde_json::Value::String(session_id.to_string());
    if !server.platform.trim().is_empty() {
        entry["platform"] = serde_json::Value::String(server.platform.trim().to_string());
    }
    if let Some(err) = error {
        entry["error"] = serde_json::Value::String(err);
    }
    let artifacts = snapshot
        .and_then(|s| s.get("artifacts"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    entry["artifacts"] = serde_json::Value::Array(artifacts);
    // 项目信息与产物同一份快照下发：当前会话的 cwd / 分支 / worktree 由插件取，
    // 壳只搬运，不在 Rust 里重算（重算必漂移）。缺字段给空对象，Kotlin 解析不必猜。
    let project = snapshot
        .and_then(|s| s.get("project"))
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));
    entry["project"] = project;
    entry
}

/// 从上一轮快照里取某台机器的产物行，作为取数失败时的兜底。
/// 只认同会话的行：插件冷构建可能超过 GET 超时，拿上一会话的产物兜底
/// 会让右栏继续显示旧项目 / 旧文件列表。只认「有产物且无 error」的行：
/// 上一轮若也是错误，拿来兜底只会把错误钉死在界面上。
fn cached_artifacts<'a>(snapshot: &'a serde_json::Value, server_id: &str, session_id: &str) -> Option<&'a serde_json::Value> {
    let row = snapshot
        .get("servers")?
        .as_array()?
        .iter()
        .find(|e| e.get("id").and_then(|v| v.as_str()) == Some(server_id))?;
    if row.get("sessionId").and_then(|v| v.as_str()) != Some(session_id) {
        return None;
    }
    let has_artifacts = row.get("artifacts").and_then(|v| v.as_array()).map(|a| !a.is_empty()).unwrap_or(false);
    let has_error = row.get("error").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false);
    if has_artifacts && !has_error { Some(row) } else { None }
}

/// 聚合一次所有机器的产物快照。纯取数，不发事件（测试直接调它）。
fn collect_artifacts(shared: &Shared) -> serde_json::Value {
    let (servers, statuses, lan_capable, holds, prev, nav_session) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        (
            st.servers.clone(),
            st.status.clone(),
            lan_capable_now(&st),
            st.session_auth_hold.clone(),
            st.artifacts_snapshot.clone(),
            st.nav_target.as_ref().map(|t| t.session_id.clone()).unwrap_or_default(),
        )
    };
    let now = Instant::now();
    let mut hold_until: Vec<(String, Instant)> = Vec::new();
    let mut entries: Vec<serde_json::Value> = Vec::with_capacity(servers.len());

    for server in &servers {
        if let Some(until) = holds.get(&server.id) {
            if *until > now {
                let left = (*until - now).as_secs().max(1);
                entries.push(artifact_entry_json(server, Some(generated::i18n::t("密码不对或刚被临时锁定，{left} 秒后自动重试", &[("left", &left.to_string())])), None, &nav_session));
                continue;
            }
        }
        let mut candidates = sessions_candidates(server, statuses.get(&server.id));
        if !lan_capable {
            candidates.retain(|c| c.0 != "lan");
        }
        if candidates.is_empty() {
            entries.push(artifact_entry_json(server, None, cached_artifacts(&prev, &server.id, &nav_session), &nav_session));
            continue;
        }
        let mut last_err: Option<String> = None;
        let mut done = false;
        for (channel, base, pin) in candidates {
            match fetch_artifacts(channel, &base, &pin, &nav_session) {
                Ok(snapshot) => {
                    entries.push(artifact_entry_json(server, None, Some(&snapshot), &nav_session));
                    done = true;
                    break;
                }
                Err((code, err)) => {
                    if matches!(code, 401 | 403 | 429) {
                        hold_until.push((server.id.clone(), now + SESSION_AUTH_HOLD));
                    }
                    last_err = Some(err);
                }
            }
        }
        if !done {
            // 取数失败但上一轮有干净快照：继续显示产物，不写 error。
            // 写了 error 界面会整块翻成错误行，就是用户看到的「一会儿 503，一会儿又出来」。
            if let Some(cached) = cached_artifacts(&prev, &server.id, &nav_session) {
                entries.push(artifact_entry_json(server, None, Some(cached), &nav_session));
            } else {
                entries.push(artifact_entry_json(server, last_err, None, &nav_session));
            }
        }
    }

    if !hold_until.is_empty() {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        for (id, until) in hold_until {
            st.session_auth_hold.insert(id, until);
        }
    }
    serde_json::json!({ "at": now_ms(), "loading": false, "servers": entries })
}

/// 真 diff 签名：去掉每轮都变的 at 与各产物项的 generatedAt，只比内容。
fn artifacts_signature(payload: &serde_json::Value) -> String {
    let mut v = payload.clone();
    if let Some(obj) = v.as_object_mut() {
        obj.remove("at");
        obj.remove("generatedAt");
        obj.remove("loading");
        if let Some(servers) = obj.get_mut("servers").and_then(|s| s.as_array_mut()) {
            for entry in servers {
                if let Some(e) = entry.as_object_mut() {
                    e.remove("generatedAt");
                }
            }
        }
    }
    v.to_string()
}

/// 从一段 SSE 文本里只取 snapshot / patch 帧的 data 载荷（ping / retry 忽略）。
/// 纯函数，便于用含多帧与噪声的文本直接红测。
fn parse_artifacts_frames(text: &str) -> Vec<serde_json::Value> {
    let mut out = Vec::new();
    let mut event: Option<String> = None;
    for raw in text.lines() {
        let line = raw.trim_end_matches('\r');
        if let Some(rest) = line.strip_prefix("event:") {
            event = Some(rest.trim().to_string());
        } else if let Some(rest) = line.strip_prefix("data:") {
            if matches!(event.as_deref(), Some("snapshot") | Some("patch")) {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(rest.trim()) {
                    out.push(v);
                }
            }
        } else if line.trim().is_empty() {
            event = None; // 空行＝一帧结束
        }
    }
    out
}

/// 远程页立面没有 Tauri IPC：把产物快照 eval 进 `window.__pocketArtifacts`，
/// 立面的 setter 接住就重画。与 `push_sessions_snapshot` 同一套补推范式。
fn push_artifacts_snapshot(app: &AppHandle, payload: &serde_json::Value) {
    let lit = serde_json::to_string(payload).unwrap_or_else(|_| "null".to_string());
    let js = format!("window.__pocketArtifacts = {lit};");
    #[cfg(desktop)]
    {
        if let Some(window) = app.get_window("main") {
            for webview in window.webviews() {
                let _ = webview.eval(&js);
            }
        } else {
            for webview in app.webview_windows().values() {
                let _ = webview.eval(&js);
            }
        }
    }
    #[cfg(mobile)]
    {
        if let Some(webview) = app.get_webview("main") {
            let _ = webview.eval(&js);
        }
    }
}

/// 产物聚合的唯一出口：collect → 真 diff → 写回 → 三路广播。
/// SSE 来帧、兜底轮询、配置变更都只调它，不再各写一份 emit。
fn recompute_artifacts(app: &AppHandle, shared: &Shared) {
    // 首轮无快照时先发一帧 loading，右抽屉立刻画骨架并写「正在读取…」。
    // 这一帧不写回 artifacts_snapshot，取数完成后再发真正的快照。
    let send_loading = {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        take_initial_loading(&mut st.artifacts_loading_sent)
    };
    if send_loading {
        shell_api::shell_emit(KIND_ARTIFACTS, &loading_frame(now_ms()));
    }
    let payload = collect_artifacts(shared);
    let count = payload
        .get("servers")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        if artifacts_signature(&payload) == artifacts_signature(&st.artifacts_snapshot) {
            return;
        }
        st.artifacts_snapshot = payload.clone();
    }
    crate::native_log::log(format!("产物快照已更新：{count} 台"));
    // 三路：原生抽屉（Kotlin）、Tauri 事件（页面）、立面 eval（远程页）。
    shell_api::shell_emit(KIND_ARTIFACTS, &payload);
    push_artifacts_snapshot(app, &payload);
}

/// 产物兜底聚合线程：等 SSE 信号或低频兜底，醒来委托 [`recompute_artifacts`]。
fn spawn_artifacts_sync(app: AppHandle, shared: Shared) {
    let bus = shared.lock().unwrap_or_else(|e| e.into_inner()).artifacts_bus.clone();
    std::thread::spawn(move || loop {
        if !shared.lock().unwrap_or_else(|e| e.into_inner()).polling_paused {
            recompute_artifacts(&app, &shared);
        }
        bus.wait(Duration::from_secs(SESSIONS_SYNC_SECS));
    });
}

/// 一条产物 SSE 长连接。只读「有没有来数据」，不解析帧内容：
/// 聚合全在 [`collect_artifacts`] 里算（SSOT），这里再算一份必然漂移。
fn stream_artifacts(shared: &Shared, base: &str, pin: &str, session: &str, gen: u64) -> StreamOutcome {
    // 只设连上/单次读超时，绝不设整体 .timeout()（长连接会被掐断）。
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(SESSIONS_STREAM_CONNECT_SECS))
        .timeout_read(Duration::from_secs(SESSIONS_STREAM_READ_SECS))
        .redirects(0)
        .build();
    let res = match app_tagged(agent.get(&artifacts_stream_url(base, pin, session)))
        .set("accept", "text/event-stream")
        .call()
    {
        Ok(res) => res,
        Err(ureq::Error::Status(404, _)) => return StreamOutcome::Unsupported,
        Err(_) => return StreamOutcome::Broken,
    };
    let bus = shared.lock().unwrap_or_else(|e| e.into_inner()).artifacts_bus.clone();
    let mut reader = res.into_reader();
    let mut buf = [0u8; 2048];
    let mut quiet = 0u32;
    loop {
        let drop = {
            let st = shared.lock().unwrap_or_else(|e| e.into_inner());
            shouldDropStream(st.polling_paused, bus.gen() != gen, quiet)
        };
        if let Some(outcome) = drop {
            return outcome;
        }
        match reader.read(&mut buf) {
            Ok(0) => return StreamOutcome::Broken,
            Ok(_) => {
                quiet = 0;
                bus.signal();
            }
            Err(e) if matches!(e.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock) => {
                quiet += 1;
            }
            Err(_) => return StreamOutcome::Broken,
        }
    }
}

/// 一台机器一条产物长连接。断线退避重连，配置一变就收线退出。
fn subscribe_artifacts(shared: Shared, bus: Arc<SessionsBus>, base: String, pin: String, session: String, gen: u64) {
    loop {
        let paused = shared.lock().unwrap_or_else(|e| e.into_inner()).polling_paused;
        if paused || bus.gen() != gen {
            return;
        }
        match stream_artifacts(&shared, &base, &pin, &session, gen) {
            StreamOutcome::Stop => return,
            StreamOutcome::Unsupported => {
                std::thread::sleep(Duration::from_secs(SESSIONS_STREAM_OLD_PLUGIN_RETRY_SECS));
            }
            StreamOutcome::Broken => {
                std::thread::sleep(Duration::from_secs(SESSIONS_STREAM_RETRY_SECS));
            }
        }
    }
}

/// 产物订阅连接池管理线程：按地址簿给每台机器起一条 SSE 长连接。
/// 复用 `sessions_targets`（同机器同线路选择规则），gen 变化收线重开。
fn spawn_artifacts_subscribers(shared: Shared) {
    let bus = shared.lock().unwrap_or_else(|e| e.into_inner()).artifacts_bus.clone();
    std::thread::spawn(move || {
        let mut spawned: HashMap<String, u64> = HashMap::new();
        loop {
            let gen = bus.gen();
            if shared.lock().unwrap_or_else(|e| e.into_inner()).polling_paused {
                spawned.clear();
                bus.wait_signal(Duration::from_secs(SESSIONS_SUB_IDLE_SECS));
                continue;
            }
            let mut live: Vec<String> = Vec::new();
            for (id, base, pin) in sessions_targets(&shared) {
                live.push(id.clone());
                if spawned.get(&id) == Some(&gen) {
                    continue;
                }
                // SSE 与 GET 必须用同一个 session 作缓存 key；换会话时 nav_target
                // 落地会 bump artifacts gen，这条订阅收线重连，右栏随之换数据。
                let session = shared
                    .lock().unwrap_or_else(|e| e.into_inner())
                    .nav_target.as_ref().map(|t| t.session_id.clone()).unwrap_or_default();
                let s = shared.clone();
                let b = bus.clone();
                std::thread::spawn(move || subscribe_artifacts(s, b, base, pin, session, gen));
                spawned.insert(id, gen);
            }
            spawned.retain(|id, _| live.contains(id));
            bus.wait_signal(Duration::from_secs(SESSIONS_SUB_IDLE_SECS));
        }
    });
}

// ---------- 积分：从每台机器的插件拉快照，按机器聚合并下发 ----------
//
// 与产物同构，但更轻：积分端点没有 SSE，聚合线程只做低频兜底轮询 + 配置变更唤醒。
// 壳只做聚合与转发，不解释 totals/groups 的语义——那些归 lib/credits.mjs。

/// 拉一台机器的积分快照（阻塞；调用方在后台线程里跑）。
fn fetch_credits(channel: &str, base: &str, pin: &str) -> Result<serde_json::Value, (u16, String)> {
    let agent = build_probe_agent(SESSIONS_TIMEOUT_MS);
    // 带 x-dsh-pocket-app 只标明请求来自 App，不参与限速判断（见 app_tagged）。
    let res = app_tagged(agent.get(&credits_url(base, pin)))
        .call()
        .map_err(|e| fetch_call_error(e, SESSIONS_TIMEOUT_MS))?;
    let code = res.status();
    let line = line_label(line::LineId::parse(channel));
    // 旧插件没有积分端点：线路是通的，只是版本旧。说清楚比「没积分」有用。
    if code == 404 {
        return Err((404, generated::i18n::t(
            "{line} 线路通了，但这台电脑的插件没有积分端点；把 dsh-pocket 插件升级到最新版",
            &[("line", &line)],
        )));
    }
    if code == 401 || code == 403 || code == 429 {
        return Err((code, generated::i18n::t("{line} 线路要求密码：密码可能已更新，或被多次尝试临时锁定", &[("line", &line)])));
    }
    if code >= 400 {
        return Err((code, generated::i18n::t("{line} 线路回了 {code}", &[("line", &line), ("code", &code.to_string())])));
    }
    let body = res.into_string().map_err(|e| (0, generated::i18n::t("读积分快照失败：{e}", &[("e", &e.to_string())])))?;
    serde_json::from_str(&body).map_err(|e| (0, generated::i18n::t("积分快照不是合法 JSON：{e}", &[("e", &e.to_string())])))
}

/// 一台机器的积分行。快照里的 `at` 每轮都变，签名时单独去掉（见 [`credits_signature`]）。
/// 错误与快照分开：错误行 snapshot 显式为 null，Kotlin 据此只改积分区、不清产物区。
fn credits_entry_json(server: &Server, error: Option<String>, snapshot: Option<&serde_json::Value>) -> serde_json::Value {
    let mut entry = serde_json::json!({
        "id": server.id,
        "name": server.name,
        "snapshot": serde_json::Value::Null,
    });
    if !server.platform.trim().is_empty() {
        entry["platform"] = serde_json::Value::String(server.platform.trim().to_string());
    }
    if let Some(err) = error {
        entry["error"] = serde_json::Value::String(err);
    }
    if let Some(snap) = snapshot {
        entry["snapshot"] = snap.clone();
    }
    entry
}

/// 从上一轮快照里取某台机器的积分行，作为取数失败时的兜底。
/// 只认「有快照且无 error」的行：上一轮若也是错误，拿来兜底只会把错误钉死在界面上。
fn cached_credits<'a>(snapshot: &'a serde_json::Value, server_id: &str) -> Option<&'a serde_json::Value> {
    let row = snapshot
        .get("servers")?
        .as_array()?
        .iter()
        .find(|e| e.get("id").and_then(|v| v.as_str()) == Some(server_id))?;
    let snap = row.get("snapshot").filter(|v| v.is_object())?;
    let has_error = row.get("error").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false);
    if has_error { None } else { Some(snap) }
}

/// 聚合一次所有机器的积分快照。纯取数，不发事件（测试直接调它）。
fn collect_credits(shared: &Shared) -> serde_json::Value {
    let (servers, statuses, lan_capable, holds, prev) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        (
            st.servers.clone(),
            st.status.clone(),
            lan_capable_now(&st),
            st.session_auth_hold.clone(),
            st.credits_snapshot.clone(),
        )
    };
    let now = Instant::now();
    let mut hold_until: Vec<(String, Instant)> = Vec::new();
    let mut entries: Vec<serde_json::Value> = Vec::with_capacity(servers.len());

    for server in &servers {
        if let Some(until) = holds.get(&server.id) {
            if *until > now {
                let left = (*until - now).as_secs().max(1);
                entries.push(credits_entry_json(server, Some(generated::i18n::t("密码不对或刚被临时锁定，{left} 秒后自动重试", &[("left", &left.to_string())])), None));
                continue;
            }
        }
        let mut candidates = sessions_candidates(server, statuses.get(&server.id));
        if !lan_capable {
            candidates.retain(|c| c.0 != "lan");
        }
        if candidates.is_empty() {
            entries.push(credits_entry_json(server, None, cached_credits(&prev, &server.id)));
            continue;
        }
        let mut last_err: Option<String> = None;
        let mut done = false;
        for (channel, base, pin) in candidates {
            match fetch_credits(channel, &base, &pin) {
                Ok(snapshot) => {
                    entries.push(credits_entry_json(server, None, Some(&snapshot)));
                    done = true;
                    break;
                }
                Err((code, err)) => {
                    if matches!(code, 401 | 403 | 429) {
                        hold_until.push((server.id.clone(), now + SESSION_AUTH_HOLD));
                    }
                    last_err = Some(err);
                }
            }
        }
        if !done {
            // 取数失败但上一轮有干净快照：继续显示积分，不写 error。
            if let Some(cached) = cached_credits(&prev, &server.id) {
                entries.push(credits_entry_json(server, None, Some(cached)));
            } else {
                entries.push(credits_entry_json(server, last_err, None));
            }
        }
    }

    if !hold_until.is_empty() {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        for (id, until) in hold_until {
            st.session_auth_hold.insert(id, until);
        }
    }
    serde_json::json!({ "at": now_ms(), "loading": false, "servers": entries })
}

/// 真 diff 签名：去掉顶层 at 与每台机器快照内的 at，只比内容。
fn credits_signature(payload: &serde_json::Value) -> String {
    let mut v = payload.clone();
    if let Some(obj) = v.as_object_mut() {
        obj.remove("at");
        obj.remove("loading");
        if let Some(servers) = obj.get_mut("servers").and_then(|s| s.as_array_mut()) {
            for entry in servers {
                if let Some(e) = entry.as_object_mut() {
                    e.remove("at");
                    if let Some(snap) = e.get_mut("snapshot").and_then(|s| s.as_object_mut()) {
                        snap.remove("at");
                    }
                }
            }
        }
    }
    v.to_string()
}

/// 积分聚合的唯一出口：collect → 真 diff → 写回 → 广播。
/// 兜底轮询、配置变更都只调它，不各写一份 emit。
///
/// 两路广播：原生抽屉走 push_event，本地页走 Tauri 事件。
/// 第三路远程页 eval（window.__pocketCredits）留给立面 JS 就位后再接，
/// 本轮不动立面（那份文件属于别的 agent）。
fn recompute_credits(app: &AppHandle, shared: &Shared) {
    // 首帧：有缓存先画缓存，没有才画骨架。只发一次，不等兜底周期。
    let first = {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        take_initial_loading(&mut st.credits_loading_sent)
    };
    if first {
        let cached = shared.lock().unwrap_or_else(|e| e.into_inner()).credits_snapshot.clone();
        let frame = if credits_cache_worth_saving(&cached) { cached } else { loading_frame(now_ms()) };
        shell_api::shell_emit(KIND_CREDITS, &frame);
    }
    let payload = collect_credits(shared);
    let count = payload
        .get("servers")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        if credits_signature(&payload) == credits_signature(&st.credits_snapshot) {
            return;
        }
        st.credits_snapshot = payload.clone();
    }
    if credits_cache_worth_saving(&payload) {
        if let Err(e) = write_credits_cache(app, &payload) {
            crate::native_log::log(format!("积分缓存写盘失败：{e}"));
        }
    }
    crate::native_log::log(format!("积分快照已更新：{count} 台"));
    shell_api::shell_emit(KIND_CREDITS, &payload);
}

/// 积分兜底聚合线程：等配置变更信号或 60 秒兜底，醒来委托 [`recompute_credits`]。
fn spawn_credits_sync(app: AppHandle, shared: Shared) {
    let bus = shared.lock().unwrap_or_else(|e| e.into_inner()).credits_bus.clone();
    std::thread::spawn(move || loop {
        if !shared.lock().unwrap_or_else(|e| e.into_inner()).polling_paused {
            recompute_credits(&app, &shared);
        }
        bus.wait(Duration::from_secs(CREDITS_SYNC_SECS));
    });
}

/// 在页面里打开某个会话的脚本。
///
/// 两条路：首选插件的客户端模块挂上的 `__dshPocketOpenSession`（它拿得到 `uiWorkspace`，
/// 走的是页面自己的路由，不重载）；宿主/插件版本旧、钩子不在时退化成点会话列表里的那一项
/// （`[data-session-id]`），再退就是什么都不做——调用方据此提示。
/// 旧 Android WebView（Chrome 95）缺 AbortSignal.throwIfAborted（Chrome 112+ 才有）。
/// DSH 的 workspaceNavigation.replaceMain 第一行就调它，缺了就抛 TypeError——而
/// open/new_session_js 里 `try { hook(id) } catch(e){}` 会把异常吞掉，界面停在 hero、
/// logcat 也看不到错。所以在调 hook 的同一个 eval 里同步装补丁，不等 3 秒轮询。
///
/// 权威定义在 `lib/proxy.mjs` 的 `RANDOM_UUID_POLYFILL`（代理注入每个 HTML 的 head，
/// 页面一加载就有）；这里是**兜底**：页面可能是在补丁加进代理之前载入的、或者命中
/// WebView 缓存没经过代理，那种情况下只能靠这次 eval 现补。
const WEBVIEW_POLYFILL_JS: &str = r#";(function(){
  var g = self;
  function def(o, k, v) { try { if (o && o[k] === undefined) { o[k] = v; } } catch (e) {} }
  var A = g.Array && g.Array.prototype;
  try {
    if (g.AbortSignal && !g.AbortSignal.prototype.throwIfAborted) {
      g.AbortSignal.prototype.throwIfAborted = function(){
        if (this.aborted) { throw this.reason; }
      };
    }
  } catch (e) {}
  def(g.Promise, 'withResolvers', function(){
    var res, rej;
    var p = new g.Promise(function(a, b){ res = a; rej = b; });
    return { promise: p, resolve: res, reject: rej };
  });
  if (A) {
    def(A, 'toSorted', function(cmp){ var a = A.slice.call(this); a.sort(cmp); return a; });
    def(A, 'toReversed', function(){ return A.slice.call(this).reverse(); });
    def(A, 'toSpliced', function(){ var a = A.slice.call(this); var args = A.slice.call(arguments); a.splice.apply(a, args); return a; });
    def(A, 'with', function(i, v){ var a = A.slice.call(this); var n = a.length; var k = i < 0 ? n + i : i; if (k < 0 || k >= n) { throw new RangeError('Invalid index'); } a[k] = v; return a; });
    def(A, 'findLast', function(fn, t){ for (var i = this.length - 1; i >= 0; i--) { if (fn.call(t, this[i], i, this)) { return this[i]; } } });
    def(A, 'findLastIndex', function(fn, t){ for (var i = this.length - 1; i >= 0; i--) { if (fn.call(t, this[i], i, this)) { return i; } } return -1; });
  }
  def(g.Object, 'hasOwn', function(o, k){ return g.Object.prototype.hasOwnProperty.call(o, k); });
  def(g.Object, 'groupBy', function(items, fn){
    var out = new g.Object(), it = g.Array.from(items), i = 0;
    for (; i < it.length; i++) { var key = String(fn(it[i], i)); if (!g.Object.prototype.hasOwnProperty.call(out, key)) { out[key] = new g.Array(); } out[key].push(it[i]); }
    return out;
  });
  def(g, 'structuredClone', function(v){ return g.JSON.parse(g.JSON.stringify(v)); });
})();"#;

fn open_session_js(session_id: &str, workspace: &str) -> String {
    let quoted = serde_json::to_string(session_id).unwrap_or_else(|_| "\"\"".to_string());
    let quoted_ws = serde_json::to_string(workspace).unwrap_or_else(|_| "\"\"".to_string());
    // 重试：页面刚加载时客户端模块还可能没挂上钩子、会话列表也还没渲染，
    // 一次性注入会静默失败。走中继冷启动时插件包要十几秒才跑完
    //（55 个插件、7.9 MB），窗口必须盖住它：300ms × 200 次（60 秒），
    // 会话一开出来（`opened()` 为真）立刻停。
    //
    // 判断切成功只认屏幕上那个 `[data-conversation-session]` 标记，不看钩子的返回值：
    // 钩子可能是旧版（内部直接读 ctx.uiWorkspace，调用即抛），也可能根本不返回值，
    // 两者的行为都不代表页面真的换了会话。屏幕标记是唯一可信的事实。
    format!(
        r#"{polyfill};(function(){{
  var id = {quoted}, ws = {quoted_ws}, left = 200, observer = null;
  // 抽屉里「当前这条」的高亮靠它：壳打开会话走的是 eval，地址栏不会出现 ?session=，
  // 只按 location.search 判断就永远高亮不到任何一条。
  window.__pocketCurrentSession = id;
  function opened() {{
    var el = document.querySelector('[data-conversation-session]');
    return !!el && el.getAttribute('data-conversation-session') === id;
  }}
  function reveal() {{
    // 会话已切过去，停掉 Observer；300ms 轮询兜底留给下面 tick 自己收尾。
    if (observer) {{ try {{ observer.disconnect(); }} catch (e) {{}} observer = null; }}
  }}
  function listed() {{
    // 页面自己的会话列表里有没有这一条。切到另一台电脑时会话列表要等同步，
    // 这时候调钩子会在 DSH 里开出一条「只有 id、没有内容」的空会话。
    try {{
      return !!document.querySelector('[data-session-id="' + id.replace(/"/g, '\\"') + '"]');
    }} catch (e) {{ return false; }}
  }}
  function ready() {{
    // 客户端服务是异步装上的。会话视图会在 sessions 服务还没注册时就画出来，
    // 这时点开会话会抛 `conversation.input: sessions service unavailable`，
    // 界面留下一条空会话或半截页面。插件装好后才置这个标记。
    return window.__dshPocketReady === true;
  }}
  function trigger() {{
    var hook = window.__dshPocketOpenSession;
    var el = document.querySelector('[data-session-id="' + id.replace(/"/g, '\\"') + '"]');
    // 两件事都要等到：页面服务装好了，且列表里已经有这一条。
    // 等不到也不能一直不点，最后几轮放开，交给用户自己看。
    var ticks = 200 - left;
    var waitedLongEnough = ticks >= 8;
    var canOpen = ready() && (el || ticks >= 12);
    // 先连工作区再开会话：换电脑后页面是重新载入的，那条会话所在的工作区
    // 还没接上，直接 openSession 会被 DSH 判成未知会话，留下的就是空会话。
    var inWs = window.__dshPocketOpenInWorkspace;
    if ((canOpen || waitedLongEnough && ticks >= 16)) {{
      if (ws && typeof inWs === 'function') {{
        try {{ inWs(ws, id); }} catch (e) {{}}
      }} else if (typeof hook === 'function') {{
        try {{ hook(id); }} catch (e) {{}}
      }}
    }}
    if (opened()) return;
    if (el && typeof el.click === 'function') el.click();
  }}
  // 标记一出现就停掉 Observer，不必等下一次 300ms 轮询。
  // Observer 盯 property 变化，不依赖上游钩子按时调用；300ms 轮询留作兜底。
  try {{
    observer = new MutationObserver(function() {{
      if (opened()) reveal();
    }});
    observer.observe(document.documentElement, {{
      subtree: true, attributes: true, attributeFilter: ['data-conversation-session']
    }});
  }} catch (e) {{}}
  (function tick() {{
    if (opened()) {{ reveal(); return; }}
    trigger();
    if (--left <= 0) {{
      // 重试耗尽：钩子与列表都没点开，停掉 Observer，交给用户自己点。
      reveal();
      return;
    }}
    setTimeout(tick, 300);
  }})();
}})();"#,
        polyfill = WEBVIEW_POLYFILL_JS,
    )
}

/// 「新建会话」待办在 `pending_sessions` 里的值前缀。
///
/// 会话切换存的是会话 id（十六进制，不含冒号），这里加一个不会撞的前缀标记，
/// 让 on_page_load 能区分「补切已有会话」和「补建新会话」，共用一张待办表，
/// 不必再往 AppState 加一张 map。
/// 常驻 WebView 切机器时算目标：回环地址 + 点开会话的脚本，但不导航。
///
/// 由 `shell.residentTarget` 调用。页面已经加载在这台机器的 WebView 上，
/// 只需把它提到前台并执行这段 JS；导航会整页重载，正是要避免的那件事。
pub(crate) fn resident_target(
    shared: &Shared,
    server_id: &str,
    session_id: &str,
    workspace: &str,
) -> (String, String) {
    let (servers, status, tailcat_base) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        (
            st.servers.clone(),
            st.status.get(server_id).cloned().unwrap_or_default(),
            st.status.get(server_id).map(|x| x.tailcat_base.clone()).unwrap_or_default(),
        )
    };
    // 选这台机器当前通的线路（优先级顺序），常驻页不二次探测。
    let channel = line::LineId::PREFERENCE
        .iter()
        .copied()
        .find(|l| status.ok_for(*l))
        .map(|l| l.as_str().to_string())
        .unwrap_or_else(|| "lan".to_string());
    let url = servers.iter()
        .find(|s| &s.id == server_id)
        .and_then(|s| view_entry(s, &channel, &tailcat_base))
        .unwrap_or_default();
    // 记 active：中继的转发目标由它算出来。记晚了 B 槽页面第一个请求吃 503。
    {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        st.active = Some((server_id.to_string(), channel.clone()));
    }
    let js = if session_id.is_empty() {
        new_session_js(workspace)
    } else {
        open_session_js(session_id, workspace)
    };
    let _ = channel;
    (url, js)
}

const PENDING_NEW_SESSION_PREFIX: &str = "pending-new-session:";
/// 导航地址上的一次性参数：只给 WebView 认（强迫它重新取文档），
/// 中继转发上游前会摘掉。
const NAV_BUST_PARAM: &str = "dsh-pocket-nav";

/// 在页面里于某工作区新建一条会话的脚本。
///
/// 走页面的 `__dshPocketNewSession` 钩子（它拿得到 `uiWorkspace.startSession`）。
/// 冷启动时钩子可能还没挂上，所以等它出现；一旦出现只调一次——和「切会话」不同，
/// 新建重复调用会建出多条会话，绝不能靠反复试。
fn new_session_js(workspace_id: &str) -> String {
    let quoted = serde_json::to_string(workspace_id).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        r#"{polyfill};(function(){{
  var wid = {quoted}, left = 20;
  (function tick() {{
    var hook = window.__dshPocketNewSession;
    if (typeof hook === 'function') {{
      try {{ hook(wid); }} catch (e) {{}}
      return; // 钩子出现就调这一次，不再重试，避免建出多条
    }}
    if (--left <= 0) {{
      return;
    }}
    setTimeout(tick, 300);
  }})();
}})();"#,
        polyfill = WEBVIEW_POLYFILL_JS,
    )
}

/// 抽屉点了一条会话：切到那台机器并把页面切到那个会话。
///
/// 页面已经在内存里（桌面端每台机器每个一条线一个 webview）就直接注入脚本，不重载；
/// 页面还没加载（首次进、手机端只有一个 webview）就记进 `pending_sessions`，
/// 由 `on_page_load` 在加载完成后补这一跳——这样既不丢点击，也不用轮询等加载。
#[tauri::command]
fn open_session(
    app: AppHandle,
    state: tauri::State<Shared>,
    id: String,
    session_id: String,
    workspace_id: Option<String>,
) -> Result<(), String> {
    // S2：业务真源在 shell.openSession 分支，桌面不再直连 open_session_inner。
    let _ = (&app, &state);
    let params = serde_json::json!({
        "serverId": id,
        "sessionId": session_id,
        "workspaceId": workspace_id.unwrap_or_default(),
    })
    .to_string();
    let reply = ShellReply::parse(&shell_api::shell_dispatch("shell.openSession", &params));
    match reply.error() {
        Some(error) => Err(error),
        None => Ok(()),
    }
}

/// `open_session` 的实体。抽出来是因为原生壳（JNI 桥）也要走这一条：
/// 复制一份逻辑迟早和 IPC 那条分叉，两边行为一旦不一样，真机上就会出现
/// 「点会话没反应，但从页面点就正常」这种最难查的错。
pub(crate) fn open_session_inner(
    app: &AppHandle,
    shared: &Shared,
    id: &str,
    session_id: &str,
    workspace: &str,
) -> Result<(), String> {
    if session_id.trim().is_empty() {
        return Err(generated::i18n::t("会话 id 不能为空", &[]));
    }
    let (label, pending_key, channel) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        let server = st
            .servers
            .iter()
            .find(|s| s.id == id)
            .cloned()
                    .ok_or_else(|| generated::i18n::t("电脑不存在", &[]))?;
        let channel = st
            .status
            .get(&server.id)
            .and_then(|s| {
                // 三条线按选线优先级取第一条通的；不再二分，否则 Tailcat
                // 通着也会被记成内网，待办会话排到错误的 label 上。
                line::LineId::PREFERENCE
                    .iter()
                    .copied()
                    .find(|l| s.ok_for(*l))
                    .map(|l| l.as_str())
            })
            .unwrap_or("lan");
        (view_label(&server.id, channel), pending_label(&server.id, channel), channel)
    };

    // 桌面端按 label 找已开的 webview；手机端单 webview 不用它。
    #[cfg(mobile)]
    let _ = &label;

    #[cfg(desktop)]
    {
        // 页面已在内存里：直接切过去 + 注入。没有这个 label 就说明还没连过这台。
        if let Some(view) = app.get_webview(&label) {
            // 不走 connect_to，产物订阅的权威得在这里补写，否则仍挂在上一台电脑的会话上。
            sync_nav_target_for_injected_session(shared, id, session_id, workspace, channel);
            let _ = view.eval(&open_session_js(session_id, workspace));
            activate_view(app, shared, &label)?;
            return Ok(());
        }
    }

    // 手机端只有一个 webview。它已经停在这台电脑上时，再导航一次就是整页重载：
    // 白屏、会话列表重拉、没发出去的草稿被冲掉。所以先看当前页在不在同一来源上，
    // 在就直接同源注入——和桌面端「切到已有页面」是同一个意思。
    #[cfg(mobile)]
    {
        let on_this_server = {
            let st = shared.lock().unwrap_or_else(|e| e.into_inner());
            // 停在本机回环口时，页面本身看不出是哪台电脑的——回环地址对每台都一样，
            // 只有 active 记着。缺这一条就会把 B 机器的操作注入到 A 的页面上。
            let same_active = matches!(&st.active, Some((aid, _)) if aid == &id);
            st.servers
                .iter()
                .find(|s| s.id == id)
                .map(|server| same_active && mobile_page_on_server(app, server))
                .unwrap_or(false)
        };
        if on_this_server {
            if let Some(view) = app
                .get_webview_window("main")
                .or_else(|| app.webview_windows().values().next().cloned())
            {
                // 同一台电脑、页面就在眼前：不导航，直接注入点开。进度层只留一句就走。
                // 会话换了，导航权威与产物订阅 gen 仍要跟着换。
                sync_nav_target_for_injected_session(shared, id, session_id, workspace, channel);
                report_open_progress(&app, "open", generated::i18n::t("页面已在当前电脑上，直接点开会话…", &[]));
                let _ = view.eval(&open_session_js(session_id, workspace));
                return Ok(());
            }
        }
    }

    {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        st.pending_sessions.insert(pending_key.clone(), session_id.to_string());
        st.pending_workspaces.insert(pending_key.clone(), workspace.to_string());
    }

    // 手机端只有一个 webview，而且它开机时停在本地列表页：只记 pending 没有任何人
    // 会去加载那台电脑，抽屉里点会话就变成「点了没反应」。这里顺着待办导航过去，
    // 让新页的 on_page_load 把这条会话点开。
    #[cfg(mobile)]
    {
        let mut navigated = false;
        connect_to(app, shared.clone(), id, None, false, false, Some(&mut navigated), Some((session_id, workspace)))
            .map_err(|e| generated::i18n::t("打开这条会话失败：{e}", &[("e", &e.to_string())]))?;
        // 只有「没导航」时页面加载才会缺这一跳，需要自己消费待办。
        // 导航了就交给新页的 on_page_load——那里已经 eval 了 open_session_js。
        // 不能用 page_on_relay(app) 重查：导航异步，返回时页面可能已经变成回环口，
        // 那样会把待办从新页底下抢走、脚本打在即将销毁的旧页上，会话永远停在 hero。
        if !navigated {
            let dropped = shared.lock().unwrap_or_else(|e| e.into_inner()).pending_sessions.remove(&pending_key);
            if dropped.is_some() {
                if let Some(view) = app
                    .get_webview_window("main")
                    .or_else(|| app.webview_windows().values().next().cloned())
                {
                    report_open_progress(&app, "open", generated::i18n::t("正在点开会话…", &[]));
                    let _ = view.eval(&open_session_js(session_id, workspace));
                }
            }
        }
    }

    Ok(())
}

/// 抽屉工作区右侧的加号：切到那台机器，并在该工作区新建一条会话。
///
/// 网页模式与 `open_session_inner` 同构：页面已在内存里就直接注入新建脚本；页面还没加载
/// （手机端只有一个 webview、首次进某台机器）就记一条带前缀的待办，让
/// `on_page_load` 在加载完补建——这样点非当前机器的加号时能「先切后建」，不丢点击。
/// 原生模式不加载 DSH 页面，钩子根本不在；那条路走插件端点建会话并把 id 回给壳。
pub(crate) fn new_session_inner(
    app: &AppHandle,
    shared: &Shared,
    id: &str,
    workspace_id: &str,
    _agent_preset: Option<&str>,
) -> Result<(String, String), String> {
    if workspace_id.trim().is_empty() {
        return Err(generated::i18n::t("工作区 id 不能为空", &[]));
    }
    // 原生模式导航被抑制，页面不会加载，待办永远没人消费（桥却回 ok）。
    // 这里直接按机器选线 POST 到插件端点，让宿主建会话并返回 id。
    #[cfg(mobile)]
    {
        if SUPPRESS_WEB_NAV.load(Ordering::Relaxed) {
            let (sid, title) = new_session_on_server(shared, id, workspace_id, _agent_preset)
                .map_err(|e| generated::i18n::t("新建会话失败：{e}", &[("e", &e.to_string())]))?;
            // 宿主已经确认建出会话。先推一条权威 patch，抽屉不等全量重算就出现进行中行。
            // 全量重算仍由 JNI 分支兜底，晚到的快照按同一 id 收敛，不会留下两行。
            let rev = {
                let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
                let entry = st.sessions_patch_rev.entry(id.to_string()).or_insert(0);
                *entry = entry.saturating_add(1);
                *entry
            };
            let mut patch = new_session_patch_row(&sid, workspace_id, &title, now_ms());
            patch.server_id = id.to_string();
            patch.rev = rev;
            emit_sessions_patch(app, shared, patch);
            return Ok((sid, title));
        }
    }
    let (label, pending_key, _machine) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        let server = st
            .servers
            .iter()
            .find(|s| s.id == id)
            .cloned()
            .ok_or_else(|| generated::i18n::t("电脑不存在", &[]))?;
        let channel = st
            .status
            .get(&server.id)
            .and_then(|s| {
                // 三条线按选线优先级取第一条通的；不再二分，否则 Tailcat
                // 通着也会被记成内网，待办会话排到错误的 label 上。
                line::LineId::PREFERENCE
                    .iter()
                    .copied()
                    .find(|l| s.ok_for(*l))
                    .map(|l| l.as_str())
            })
            .unwrap_or("lan");
        (view_label(&server.id, channel), pending_label(&server.id, channel), server.name)
    };

    // 桌面端按 label 找已开的 webview；手机端单 webview 不用它。
    #[cfg(mobile)]
    let _ = &label;

    #[cfg(desktop)]
    {
        if let Some(view) = app.get_webview(&label) {
            let _ = view.eval(&new_session_js(workspace_id));
            activate_view(app, shared, &label)?;
            return Ok((String::new(), String::new()));
        }
    }

    #[cfg(mobile)]
    {
        let on_this_server = {
            let st = shared.lock().unwrap_or_else(|e| e.into_inner());
            // 停在本机回环口时，页面本身看不出是哪台电脑的——回环地址对每台都一样，
            // 只有 active 记着。缺这一条就会把 B 机器的操作注入到 A 的页面上。
            let same_active = matches!(&st.active, Some((aid, _)) if aid == &id);
            st.servers
                .iter()
                .find(|s| s.id == id)
                .map(|server| same_active && mobile_page_on_server(app, server))
                .unwrap_or(false)
        };
        if on_this_server {
            if let Some(view) = app
                .get_webview_window("main")
                .or_else(|| app.webview_windows().values().next().cloned())
            {
                let _ = view.eval(&new_session_js(workspace_id));
                return Ok((String::new(), String::new()));
            }
        }
    }

    let pending = format!("{PENDING_NEW_SESSION_PREFIX}{workspace_id}");
    shared.lock().unwrap_or_else(|e| e.into_inner()).pending_sessions.insert(pending_key.clone(), pending);

    #[cfg(mobile)]
    {
        let mut navigated = false;
        connect_to(app, shared.clone(), id, None, false, false, Some(&mut navigated), None)
            .map_err(|e| generated::i18n::t("新建会话失败：{e}", &[("e", &e.to_string())]))?;
        // 同 open_session_inner：只有没导航才自己消费待办；导航了交给 on_page_load。
        if !navigated {
            let dropped = shared.lock().unwrap_or_else(|e| e.into_inner()).pending_sessions.remove(&pending_key);
            if dropped.is_some() {
                if let Some(view) = app
                    .get_webview_window("main")
                    .or_else(|| app.webview_windows().values().next().cloned())
                {
                    report_open_progress(&app, "open", generated::i18n::t("正在新建会话…", &[]));
                    let _ = view.eval(&new_session_js(workspace_id));
                }
            }
        }
    }

    Ok((String::new(), String::new()))
}

/// 通知开关的实体。原生设置页经 JNI 桥调到这里，网页设置页那一份已撤掉——
/// 通知开关只在原生侧维护，不在本地页再放一个开关。
pub(crate) fn notify_set_inner(
    app: &AppHandle,
    shared: &Shared,
    id: &str,
    on: bool,
) -> Result<bool, String> {
    let _ = &app;
    let (server, status) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        let server = st
            .servers
            .iter()
            .find(|s| s.id == id)
        .cloned()
        .ok_or_else(|| generated::i18n::t("电脑不存在", &[]))?;
        (server, st.status.get(id).cloned())
    };
    let (channel, base, pin) = sessions_candidates(&server, status.as_ref())
        .into_iter()
        .next()
        .ok_or_else(|| generated::i18n::t("这台电脑还没填地址或密码", &[]))?;
    // 线路名只从 LineId 取：以前按 lan/else 二分，relay 与 tailcat 都被叫成「公网」。
    let line = line_label(line::LineId::parse(channel));
    let url = format!(
        "{}/dsh-pocket/notify.setEnabled?token={}",
        base.trim_end_matches('/'),
        urlencode(pin.trim())
    );
    let body = serde_json::json!({
        "rpcId": format!("pocket-app-{}", now_ms()),
        "method": "notify.setEnabled",
        "payload": { "on": on },
    });
    let res = app_tagged(build_probe_agent(SESSIONS_TIMEOUT_MS)
        .post(&url))
        .set("content-type", "application/json")
        .send_string(&body.to_string())
        .map_err(|e| generated::i18n::t("{line}线路不通：{reason}", &[("line", &line), ("reason", &why_failed(&e, SESSIONS_TIMEOUT_MS))]))?;
    let code = res.status();
    if code >= 400 {
        return Err(generated::i18n::t("{line}线路回了 {code}", &[("line", &line), ("code", &code.to_string())]));
    }
    let text = res.into_string().map_err(|e| generated::i18n::t("读回包失败：{e}", &[("e", &e.to_string())]))?;
    let value: serde_json::Value =
        serde_json::from_str(&text).map_err(|_| generated::i18n::t("回包不是合法 JSON", &[]))?;
    let enabled = value
        .get("value")
        .and_then(|v| v.get("notifyEnabled"))
        .and_then(|v| v.as_bool())
        .unwrap_or(on);
    // 缓存里同步一份，抽屉/设置页不必等下一轮 10s 同步就能显示新状态。
    let payload = {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(list) = st
            .sessions_snapshot
            .get_mut("servers")
            .and_then(|v| v.as_array_mut())
        {
            for entry in list.iter_mut() {
                if entry.get("id").and_then(|v| v.as_str()) == Some(id) {
                    entry["notify"] = serde_json::Value::Bool(enabled);
                }
            }
        }
        st.sessions_snapshot.clone()
    };
    shell_api::shell_emit(crate::shell_config::event::KIND_SESSIONS, &payload);
    Ok(enabled)
}

/// 逐类型通知开关的实体。原生设置页经 JNI 桥调到这里，与通知总开关共用出口。
pub(crate) fn notify_set_kind_inner(
    app: &AppHandle,
    shared: &Shared,
    id: &str,
    kind: &str,
    on: bool,
) -> Result<bool, String> {
    let _ = &app;
    let (server, status) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        let server = st
            .servers
            .iter()
            .find(|s| s.id == id)
        .cloned()
        .ok_or_else(|| generated::i18n::t("电脑不存在", &[]))?;
        (server, st.status.get(id).cloned())
    };
    let (channel, base, pin) = sessions_candidates(&server, status.as_ref())
        .into_iter()
        .next()
        .ok_or_else(|| generated::i18n::t("这台电脑还没填地址或密码", &[]))?;
    // 线路名只从 LineId 取：以前按 lan/else 二分，relay 与 tailcat 都被叫成「公网」。
    let line = line_label(line::LineId::parse(channel));
    let url = format!(
        "{}/dsh-pocket/notify.setKind?token={}",
        base.trim_end_matches('/'),
        urlencode(pin.trim())
    );
    let body = serde_json::json!({
        "rpcId": format!("pocket-app-{}", now_ms()),
        "method": "notify.setKind",
        "payload": { "kind": kind, "on": on },
    });
    let res = app_tagged(build_probe_agent(SESSIONS_TIMEOUT_MS)
        .post(&url))
        .set("content-type", "application/json")
        .send_string(&body.to_string())
        .map_err(|e| generated::i18n::t("{line}线路不通：{reason}", &[("line", &line), ("reason", &why_failed(&e, SESSIONS_TIMEOUT_MS))]))?;
    let code = res.status();
    if code >= 400 {
        return Err(generated::i18n::t("{line}线路回了 {code}", &[("line", &line), ("code", &code.to_string())]));
    }
    let text = res.into_string().map_err(|e| generated::i18n::t("读回包失败：{e}", &[("e", &e.to_string())]))?;
    let value: serde_json::Value =
        serde_json::from_str(&text).map_err(|_| generated::i18n::t("回包不是合法 JSON", &[]))?;
    let enabled = value
        .get("value")
        .and_then(|v| v.get("on"))
        .and_then(|v| v.as_bool())
        .unwrap_or(on);
    // 缓存里同步一份，原生设置页不必等下一轮 10s 同步就能显示新状态。
    let payload = {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(list) = st
            .sessions_snapshot
            .get_mut("servers")
            .and_then(|v| v.as_array_mut())
        {
            for entry in list.iter_mut() {
                if entry.get("id").and_then(|v| v.as_str()) == Some(id) {
                    let kinds = entry
                        .as_object_mut()
                        .and_then(|e| e.get_mut("notifyKinds"))
                        .and_then(|v| v.as_object_mut());
                    if let Some(kinds) = kinds {
                        kinds.insert(kind.to_string(), serde_json::Value::Bool(enabled));
                    }
                }
            }
        }
        st.sessions_snapshot.clone()
    };
    shell_api::shell_emit(crate::shell_config::event::KIND_SESSIONS, &payload);
    Ok(enabled)
}

/// 立刻聚合一次并广播：抽屉首次打开、用户点「刷新」时用，不必等下一轮。
/// 走聚合出口，保证本地页 emit 与远程页 eval 补推拿到的是同一份、且会更新缓存。
#[tauri::command]
fn sessions_refresh(app: AppHandle, state: tauri::State<Shared>) -> serde_json::Value {
    // S2：与安卓 shell.sessions 走同一条缓存回包 + 后台重算路径。
    // 冷启动首帧可能拿到旧缓存，S4 前端迁到统一事件后由推送补齐。
    let _ = (&app, &state);
    let reply = ShellReply::parse(&shell_api::shell_dispatch("shell.sessions", "{}"));
    reply.into_object().unwrap_or(serde_json::Value::Null)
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

/// 待办会话按 webview label 排队：手机端只有一个主 webview，label 恒为 "main"；
/// 桌面端每台机器每条线一个 webview，沿用 view_label。on_page_load 用 webview.label()
/// 取待办，两边必须对齐，否则跨机器切会话会停在首页。
#[cfg(mobile)]
fn pending_label(_id: &str, _channel: &str) -> String {
    "main".to_string()
}

#[cfg(desktop)]
fn pending_label(id: &str, channel: &str) -> String {
    view_label(id, channel)
}

/// 从 webview label 反解出 (电脑 id, 线路)。
///
/// id 是 `new_id()` 生成的十六进制串，不含 `-`，所以按最后一个 `-` 切分是安全的；
/// 通道只可能是 lan / wan，别的值一律当不认识（返回 None，交回给 `st.active` 兜底）。
fn parse_view_label(label: &str) -> Option<(String, String)> {
    let rest = label.strip_prefix("pocket-")?;
    let (id, ch) = rest.rsplit_once('-')?;
    // 线路名只认 LineId 认识的那三个；`wan` 是旧线上名，同样接受（读旧数据容错）。
    if id.is_empty() || line::LineId::parse(ch).is_none() {
        return None;
    }
    Some((id.to_string(), ch.to_string()))
}

/// 会话全览的一格：一台机器的一条线上，一个「进行中」会话。
///
/// 与 [`view_label`] 的「机器 × 线路」不同，全览按会话分格：同一台机器上两个
/// 进行中的会话必须是两个独立 webview，否则一个页面只能显示其中一个。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OverviewCell {
    pub server_id: String,
    pub channel: String,
    pub session_id: String,
    pub title: String,
}

/// 全览专用 label：前缀让 [`is_overview_label`] 能与普通分屏格区分开，
/// 同时仍以 `pocket-` 开头，沿用 hide_views / sync_views_to_window 的收拢逻辑。
///
/// 会话 id 会被放进 `dshpocket://close-cell?label=…`，所以不直接拼原文：
/// 取 DefaultHasher 的十六进制（只含 `[0-9a-z-]`，不引入新依赖），
/// id 是 `new_id()` 的十六进制串、channel 只可能是
/// lan/wan，都不含 `-`；需要找格子时拿 `st.overview` 里的 [`OverviewCell`]
/// 重新生成 label 比对即可，不做反解。
fn overview_label(id: &str, channel: &str, session_id: &str) -> String {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut h = DefaultHasher::new();
    session_id.hash(&mut h);
    format!("pocket-ov-{id}-{channel}-{:016x}", h.finish())
}

fn is_overview_label(label: &str) -> bool {
    label.starts_with("pocket-ov-")
}

/// 从会话快照里抽出所有「进行中」的会话，作为全览格子的唯一来源。
///
/// 只认 `online == true` 的机器（离线的快照可能还是上一轮缓存），只认
/// `running == true` 的会话；displayTitle 优先，缺失时退回 title。
fn running_cells(payload: &serde_json::Value) -> Vec<OverviewCell> {
    let Some(servers) = payload.get("servers").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for server in servers {
        if server.get("online").and_then(|v| v.as_bool()) != Some(true) {
            continue;
        }
        let id = server.get("id").and_then(|v| v.as_str()).unwrap_or_default();
        let channel = server.get("channel").and_then(|v| v.as_str()).unwrap_or_default();
        if id.is_empty() {
            continue;
        }
        let Some(workspaces) = server.get("workspaces").and_then(|v| v.as_array()) else {
            continue;
        };
        for ws in workspaces {
            let Some(sessions) = ws.get("sessions").and_then(|v| v.as_array()) else {
                continue;
            };
            for sess in sessions {
                if sess.get("running").and_then(|v| v.as_bool()) != Some(true) {
                    continue;
                }
                let session_id = sess.get("id").and_then(|v| v.as_str()).unwrap_or_default();
                if session_id.is_empty() {
                    continue;
                }
                let title = sess
                    .get("displayTitle")
                    .and_then(|v| v.as_str())
                    .filter(|t| !t.is_empty())
                    .or_else(|| sess.get("title").and_then(|v| v.as_str()))
                    .unwrap_or_default()
                    .to_string();
                out.push(OverviewCell {
                    server_id: id.to_string(),
                    channel: channel.to_string(),
                    session_id: session_id.to_string(),
                    title,
                });
            }
        }
    }
    out
}

/// 规划一轮同步后的全览格子：保留 current（含已结束的），把快照里新出现的 running 追加，
/// 跳过用户手动关掉的，最多 max 格。只加不删，同步天然幂等。
fn plan_overview_cells(
    current: &[OverviewCell],
    payload: &serde_json::Value,
    closed: &[String],
    max: usize,
) -> Vec<OverviewCell> {
    if max == 0 {
        return Vec::new();
    }
    let mut out: Vec<OverviewCell> = current
        .iter()
        .filter(|c| !closed.iter().any(|key| key == &pending_key(c)))
        .cloned()
        .collect();
    for cell in running_cells(payload) {
        if out.len() >= max {
            break;
        }
        if closed.iter().any(|key| key == &pending_key(&cell)) {
            continue;
        }
        // 身份只看「机器 + 线路 + 会话」：标题会在快照间变（改名），不能因此造出第二格。
        let key = pending_key(&cell);
        if !out.iter().any(|c| pending_key(c) == key) {
            out.push(cell);
        }
    }
    out.truncate(max);
    out
}

/// 全览格底栏的关闭按钮：只有这个会话已不在 running 集合里才允许关。
///
/// 关掉仍在进行中的会话没有意义——下一轮同步会按「新出现的 running」把它补回来，
/// 用户会看到格子闪一下又回来。会话结束了才给关，关了才记进 overview_closed。
fn can_close_cell(cell: &OverviewCell, payload: &serde_json::Value) -> bool {
    !running_cells(payload).iter().any(|c| {
        c.server_id == cell.server_id && c.channel == cell.channel && c.session_id == cell.session_id
    })
}

/// 把每台电脑的页面（子 webview）对齐到主窗口当前尺寸（上游 56d8e96）。
///
/// 子 webview 是**原生**控件，位置和大小在建的时候写死（见 connect_to 里的 add_child），
/// 主窗口后来被拖动放大缩小时它不会自己跟着变——表现就是「桌面端调整窗口大小后，
/// dsh 视图还是原来那么大、右边一大块空白」。所以主窗口每次 resize 都要重新量一次。
/// 分屏激活时不走这里，改由 relayout_split 把各格排成横列（见 run 里的单一 resize 处理器）。
#[cfg(desktop)]
fn sync_views_to_window(app: &AppHandle) {
    let shared = {
        let st = app.try_state::<Shared>();
        st.map(|s| s.inner().clone())
    };
    let (sx, sy, sw, sh) = match shared {
        Some(s) => stage_rect(app, &s),
        None => return,
    };
    let scale = app.get_window("main").and_then(|w| w.scale_factor().ok()).unwrap_or(1.0);
    if sw <= 0.0 || sh <= 0.0 { return; }
    for (label, view) in app.webviews() {
        if !label.starts_with("pocket-") {
            continue;
        }
        // 先量自己：尺寸没变就别反复 set_size（拖动窗口会连续触发 resize）。
        let current = view.size().ok().map(|s| s.to_logical::<f64>(scale));
        let same = current
            .map(|s| (s.width - sw).abs() < 1.0 && (s.height - sh).abs() < 1.0)
            .unwrap_or(false);
        if same {
            continue;
        }
        let _ = view.set_position(LogicalPosition::new(sx, sy));
        let _ = view.set_size(LogicalSize::new(sw, sh));
    }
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

/// 藏起所有「电脑页面」，但**放过** `keep` 里的那些。
///
/// 分屏期间要 N 台同时可见，不能再无差别 hide；但用户在分屏里点了某台想单独看时，
/// 又需要把非分屏的那些收起来（否则它们盖在分屏区域上）。
#[cfg(desktop)]
fn hide_views_except(app: &AppHandle, keep: &[String]) {
    for (label, view) in app.webviews() {
        if label.starts_with("pocket-") && !keep.iter().any(|k| k == &label) {
            let _ = view.hide();
        }
    }
}

/// 本地壳是否占着屏幕：非会话视图或弹窗打开时，会话区子 WebView 必须隐藏。
/// 手机上只有一个 WebView，没有让位这一说。
#[cfg(desktop)]
fn shell_context_blocks(shared: &Shared) -> bool {
    let st = shared.lock().unwrap_or_else(|e| e.into_inner());
    st.shell_view != "session" || st.shell_modal
}

#[cfg(mobile)]
fn shell_context_blocks(_shared: &Shared) -> bool {
    false
}

/// 本地壳让出屏幕后恢复会话区：分屏 / 全览回各自布局，单屏回当前 active。
#[cfg(desktop)]
fn restore_shell_views(app: &AppHandle, shared: &Shared) {
    let (in_split, in_overview) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        (!st.split.is_empty(), !st.overview.is_empty())
    };
    if in_split {
        if let Err(e) = relayout_split(app, shared) { eprintln!("恢复分屏失败：{e}"); }
        return;
    }
    if in_overview {
        if let Err(e) = relayout_overview(app, shared) { eprintln!("恢复全览失败：{e}"); }
        return;
    }
    let label = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        st.active.as_ref().map(|(id, ch)| view_label(id, ch))
    };
    if let Some(label) = label {
        if app.get_webview(&label).is_some() {
            let _ = activate_view(app, shared, &label);
        }
    }
}

/// 标记某个页面「刚用过」，并淘汰超出上限的最久未用页面。
///
/// 改前：`hide_views` 只 hide，全文件没有任何 `close()`——切过 3 台电脑的 6 条线之后，
/// 6 个 WebView 会一直留在内存里（每个 80–200 MB），且隐藏页里的 setInterval、
/// WebSocket、CSS 动画全部照跑，是 App 常驻内存和后台耗电的大头。
/// 现在最多留 [`MAX_POCKET_VIEWS`] 个，超了就销毁最久没看的那个。
///
/// 代价：被销毁的页面会丢会话态（滚动位置、输入框里没发出去的内容、页面内的临时状态）。
/// 但「切走再切回来」本来就要重新走一次连接流程，而且留在内存里的另一个视图不受影响，
/// 同一台电脑在两条线之间来回切也不会每次都重建。
#[cfg(desktop)]
fn touch_view_lru(app: &AppHandle, shared: &Shared, label: &str) {
    let victims: Vec<String> = {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        st.view_lru.retain(|l| l != label);
        st.view_lru.push(label.to_string());
        // 分屏/全览期间「存活上限」由它们自己说了算：这些页面正在同一屏里并排显示，
        // 按单屏的 2 个上限淘汰会直接把用户眼前的一格关掉。
        if !st.split.is_empty() || !st.overview.is_empty() {
            return;
        }
        if st.view_lru.len() <= MAX_POCKET_VIEWS {
            return;
        }
        let overflow = st.view_lru.len() - MAX_POCKET_VIEWS;
        st.view_lru.drain(..overflow).collect()
    };
    for victim in victims {
        // 正在显示的不销毁（正常流程下不会命中，留着当保险）
        if let Some(view) = app.get_webview(&victim) {
            let _ = view.hide();
            let _ = view.close();
        }
    }
}

/// N 格等分时的 N-1 条边界（0..1）。新开分屏、状态对不上时都用它复位。
#[cfg(any(desktop, test))]
fn normalize_edges(n: usize) -> Vec<f64> {
    if n <= 1 {
        return Vec::new();
    }
    (1..n).map(|i| i as f64 / n as f64).collect()
}

/// 边界必须严格递增、有限、且正好是 `n-1` 条；否则回到等分，别让旧状态把布局带歪。
#[cfg(any(desktop, test))]
fn effective_split_edges(edges: &[f64], n: usize) -> Vec<f64> {
    let want = n.saturating_sub(1);
    let valid = edges.len() == want
        && edges.iter().all(|e| e.is_finite() && *e > 0.0 && *e < 1.0)
        && edges.windows(2).all(|w| w[0] < w[1]);
    if valid {
        edges.to_vec()
    } else {
        normalize_edges(n)
    }
}

/// 拖动第 `index` 条边界：左右两格都不能窄于 `min_fraction`。
#[cfg(any(desktop, test))]
fn clamp_edge(edges: &[f64], index: usize, value: f64, min_fraction: f64) -> f64 {
    if index >= edges.len() {
        return value;
    }
    if !value.is_finite() {
        return edges[index];
    }
    let lo = (if index == 0 { 0.0 } else { edges[index - 1] }) + min_fraction;
    let hi = (if index + 1 == edges.len() { 1.0 } else { edges[index + 1] }) - min_fraction;
    if lo > hi {
        return edges[index];
    }
    value.clamp(lo, hi)
}

/// 按归一化边界把 `width` 切成 N 个 `(x, y, w, h)`；每条边界从相邻两格各扣 `gap/2`，
/// 露出一条能放分割条的缝。最后一格吃掉右边余数，极窄窗口下每格仍至少 1px 且不越界。
#[cfg(any(desktop, test))]
fn split_bounds(width: f64, height: f64, edges: &[f64], gap: f64) -> Vec<(f64, f64, f64, f64)> {
    let half = gap / 2.0;
    let mut marks = Vec::with_capacity(edges.len() + 2);
    marks.push(0.0);
    marks.extend(edges.iter().map(|e| e * width));
    marks.push(width);
    let last = marks.len() - 2;
    (0..=last)
        .map(|i| {
            let left_pad = if i == 0 { 0.0 } else { half };
            let right_pad = if i == last { 0.0 } else { half };
            let mut x = marks[i] + left_pad;
            if i == last {
                x = x.min((width - 1.0).max(0.0));
            }
            let end = marks[i + 1] - right_pad;
            let w = if i == last {
                (end - x).min(width - x).max(1.0)
            } else {
                (end - x).max(1.0)
            };
            (x, 0.0, w, height)
        })
        .collect()
}

/// 删掉第 `drop_index` 格后，剩余格按原比例重新铺满 0..1，返回新的 n-2 条边界。
#[cfg(any(desktop, test))]
fn drop_split_cell(edges: &[f64], drop_index: usize, n: usize) -> Vec<f64> {
    if n <= 2 {
        return Vec::new();
    }
    let eff = effective_split_edges(edges, n);
    let mut marks = Vec::with_capacity(n + 1);
    marks.push(0.0);
    marks.extend(eff.iter().copied());
    marks.push(1.0);
    let mut widths: Vec<f64> = (0..n).map(|i| (marks[i + 1] - marks[i]).max(0.0)).collect();
    if drop_index < widths.len() {
        widths.remove(drop_index);
    }
    let total: f64 = widths.iter().sum();
    let unit = 1.0 / widths.len() as f64;
    let mut out = Vec::with_capacity(widths.len().saturating_sub(1));
    let mut acc = 0.0;
    for w in widths.iter().take(widths.len().saturating_sub(1)) {
        acc += if total > 0.0 { w / total } else { unit };
        out.push(acc);
    }
    out
}

/// 会话全览的自动网格：列数取 sqrt 上取整，行数再按列数上取整。
///
/// 6 格排 3×2 而不是 6×1——全览的格子可能到 12 个，横排一列会把每格压成细条。
/// 只算形状，列宽由 `overview_edges` 决定（见 grid_bounds 的等分版）。
#[cfg(any(desktop, test))]
fn grid_shape(n: usize) -> (usize, usize) {
    if n == 0 {
        return (0, 0);
    }
    let cols = (n as f64).sqrt().ceil() as usize;
    let rows = (n + cols - 1) / cols;
    (cols, rows)
}

/// 把窗口切成 `n` 个网格格子；列宽由 `edges`（归一化，cols-1 条）决定，行高等分。
///
/// 与 [`split_bounds`] 的两点不同：这里按行列二维切，且对非有限的宽高先兜底成
/// 1px——窗口最小化时 `inner_size` 可能给 0/NaN，原生 `set_size` 收到 NaN 会炸。
/// 坏边界（长度不对 / 不递增 / 非有限）由 [`effective_split_edges`] 回落等分。
#[cfg(any(desktop, test))]
fn grid_bounds_with_edges(
    width: f64,
    height: f64,
    n: usize,
    edges: &[f64],
    gap: f64,
) -> Vec<(f64, f64, f64, f64)> {
    if n == 0 {
        return Vec::new();
    }
    let w = if width.is_finite() && width > 0.0 { width } else { 1.0 };
    let h = if height.is_finite() && height > 0.0 { height } else { 1.0 };
    let gap = if gap.is_finite() && gap >= 0.0 { gap } else { 0.0 };
    let half = gap / 2.0;
    let (cols, rows) = grid_shape(n);
    let norm = effective_split_edges(edges, cols);
    let mut marks = Vec::with_capacity(cols + 1);
    marks.push(0.0);
    marks.extend(norm.iter().map(|e| e * w));
    marks.push(w);
    let row_h = h / rows as f64;
    (0..n)
        .map(|i| {
            let col = i % cols;
            let row = i / cols;
            let x0 = marks[col];
            let x1 = marks[col + 1];
            let y0 = row as f64 * row_h;
            let y1 = (row + 1) as f64 * row_h;
            let left_pad = if col == 0 { 0.0 } else { half };
            let right_pad = if col + 1 == cols { 0.0 } else { half };
            let top_pad = if row == 0 { 0.0 } else { half };
            let bottom_pad = if row + 1 == rows { 0.0 } else { half };
            let x = (x0 + left_pad).min((w - 1.0).max(0.0));
            let y = (y0 + top_pad).min((h - 1.0).max(0.0));
            let cw = (x1 - right_pad - x).max(1.0).min((w - x).max(1.0));
            let ch = (y1 - bottom_pad - y).max(1.0).min((h - y).max(1.0));
            (x, y, cw, ch)
        })
        .collect()
}

/// 等分列的便捷版：测试与「边界全部失效」时用它。
#[cfg(any(desktop, test))]
#[allow(dead_code)]
fn grid_bounds(width: f64, height: f64, n: usize, gap: f64) -> Vec<(f64, f64, f64, f64)> {
    let (cols, _) = grid_shape(n);
    grid_bounds_with_edges(width, height, n, &normalize_edges(cols), gap)
}

/// 窗口尺寸变化时重排，并把最新布局广播给前端重画分割条。
#[cfg(desktop)]
fn relayout_split(app: &AppHandle, shared: &Shared) -> Result<(), String> {
    let (labels, edges) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        (st.split.clone(), st.split_edges.clone())
    };
    if labels.is_empty() {
        return Ok(());
    }
    let edges = effective_split_edges(&edges, labels.len());
    set_split_bounds(app, &labels, &edges)?;
    shell_api::shell_emit(crate::shell_config::event::KIND_SPLITLAYOUT, &split_layout_payload(&labels, &edges));
    Ok(())
}

/// 所有改布局的地方都广播这一个格式：labels 决定格数、edges 决定比例，
/// gap/minCell 由 Rust 常量下发，前端不再抄一份数字。
#[cfg(desktop)]
fn split_layout_payload(labels: &[String], edges: &[f64]) -> serde_json::Value {
    serde_json::json!({
        "labels": labels,
        "edges": effective_split_edges(edges, labels.len()),
        "gap": SPLIT_GAP,
        "minCell": SPLIT_MIN_CELL_PX
    })
}

/// 全览布局载荷：比横排分屏多带 cols/rows，前端据此把列分割条按列重画。
/// edges 是「列」边界（cols-1 条），不是格子数减一；坏数据回落等分。
#[cfg(desktop)]
fn overview_layout_payload(labels: &[String], edges: &[f64]) -> serde_json::Value {
    let (cols, rows) = grid_shape(labels.len());
    serde_json::json!({
        "labels": labels,
        "edges": effective_split_edges(edges, cols),
        "gap": SPLIT_GAP,
        "minCell": SPLIT_MIN_CELL_PX,
        "cols": cols,
        "rows": rows
    })
}

// ---------- 会话全览（每个进行中会话一格） ----------

/// 全览格子的 webview label 列表（行优先，与 st.overview 一致）。
#[cfg(desktop)]
fn overview_labels(cells: &[OverviewCell]) -> Vec<String> {
    cells.iter().map(pending_key).collect()
}

/// 每轮同步刷新「关闭分区」按钮的可用态：只有会话结束才亮。
/// 前端钩子还没挂上时这段调用是安全的空操作（if(f) 守卫）。
fn set_cell_closable_js(closable: bool) -> String {
    format!(
        ";(function(){{var f=window.__pocketSetCellClosable;if(f)try{{f({});}}catch(e){{}}}})();",
        closable
    )
}

/// 给全览格按网格摆位：edges 是列边界（cols-1 条），行高等分。
#[cfg(desktop)]
fn set_grid_bounds(app: &AppHandle, labels: &[String], edges: &[f64]) -> Result<(), String> {
    if labels.is_empty() {
        return Ok(());
    }
    let Some(shared) = app.try_state::<Shared>().map(|s| s.inner().clone()) else { return Ok(()) };
    let (sx, sy, sw, sh) = stage_rect(app, &shared);
    let (cols, _) = grid_shape(labels.len());
    let edges = effective_split_edges(edges, cols);
    let cells = grid_bounds_with_edges(sw, sh, labels.len(), &edges, SPLIT_GAP);
    for (label, (x, y, w, h)) in labels.iter().zip(cells) {
        if let Some(view) = app.get_webview(label) {
            let _ = view.set_position(LogicalPosition::new(sx + x, sy + y));
            let _ = view.set_size(LogicalSize::new(w, h));
            if shell_context_blocks(&shared) {
                let _ = view.hide();
            } else {
                let _ = view.show();
            }
        }
    }
    Ok(())
}

/// 重排全览并把最新布局广播给前端重画列分割条。
#[cfg(desktop)]
fn relayout_overview(app: &AppHandle, shared: &Shared) -> Result<(), String> {
    let (labels, edges) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        (overview_labels(&st.overview), st.overview_edges.clone())
    };
    if labels.is_empty() {
        return Ok(());
    }
    let (cols, _) = grid_shape(labels.len());
    let edges = effective_split_edges(&edges, cols);
    set_grid_bounds(app, &labels, &edges)?;
    shell_api::shell_emit(crate::shell_config::event::KIND_OVERVIEWLAYOUT, &overview_layout_payload(&labels, &edges));
    Ok(())
}

/// 广播全览的格子表与布局（进入 / 加格 / 关格 / 退出都走它）。
#[cfg(desktop)]
fn emit_overview(app: &AppHandle, shared: &Shared) {
    let _ = &app;
    let (labels, edges) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        (overview_labels(&st.overview), st.overview_edges.clone())
    };
    let (cols, _) = grid_shape(labels.len());
    let edges = effective_split_edges(&edges, cols);
    shell_api::shell_emit(crate::shell_config::event::KIND_OVERVIEW, &serde_json::json!({ "labels": labels }));
    shell_api::shell_emit(crate::shell_config::event::KIND_OVERVIEWLAYOUT, &overview_layout_payload(&labels, &edges));
}

/// 新建（或复用）一个会话格：起一个带自定义 label 的 webview。
///
/// 「这一格该打开哪条会话」的真源是 `st.overview`（`enter_overview` / `sync_overview`
/// 都在建 webview 前写好），`session_for_page_load` 每次加载按 label 回去读，跨得过
/// 握手过渡页那一次多余的 on_page_load；这里不再往 `pending_sessions` 排队，
/// 免得留下一批永不被消费、退出全览也没人清的死条目。
#[cfg(desktop)]
fn open_overview_cell(app: &AppHandle, shared: &Shared, cell: &OverviewCell) {
    let label = pending_key(cell);
    if let Some(view) = app.get_webview(&label) {
        let _ = view.show();
        return;
    }
    let url = shared
        .lock()
        .unwrap()
        .servers
        .iter()
        .find(|s| s.id == cell.server_id)
        .and_then(|s| entry_url(s, &cell.channel));
    let Some(url) = url else { return };
    if let Err(e) = open_view_labeled(app, shared, &label, &cell.server_id, &cell.channel, &url) {
        eprintln!("打开全览格失败：{e}");
    }
}

/// 进入会话全览：按当前快照把进行中的会话铺成自动网格。
#[cfg(desktop)]
fn enter_overview(app: &AppHandle, shared: &Shared) -> Result<Vec<String>, String> {
    exit_split(app, shared);
    let payload = collect_sessions(shared);
    let cells = {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        st.sessions_snapshot = payload.clone();
        st.overview_closed.clear();
        plan_overview_cells(&[], &payload, &[], OVERVIEW_MAX)
    };
    if cells.is_empty() {
        return Err(generated::i18n::t("现在没有进行中的会话", &[]));
    }
    let (cols, _) = grid_shape(cells.len());
    {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        st.overview = cells.clone();
        st.overview_edges = normalize_edges(cols);
    }
    hide_views(app);
    for cell in &cells {
        open_overview_cell(app, shared, cell);
    }
    if let Err(e) = relayout_overview(app, shared) {
        eprintln!("全览重排失败：{e}");
    }
    emit_overview(app, shared);
    refresh_bars(app, shared);
    Ok(overview_labels(&cells))
}

/// 每轮会话同步：只加不删。发现新的 running 会话就补一格；同时刷新关闭按钮可用态。
#[cfg(desktop)]
fn sync_overview(app: &AppHandle, shared: &Shared, payload: &serde_json::Value) {
    let (cells, fresh) = {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        if st.overview.is_empty() {
            return;
        }
        let before = st.overview.clone();
        let planned = plan_overview_cells(&before, payload, &st.overview_closed, OVERVIEW_MAX);
        let added: Vec<OverviewCell> = planned
            .iter()
            .filter(|c| !before.iter().any(|b| pending_key(b) == pending_key(c)))
            .cloned()
            .collect();
        st.overview = planned.clone();
        (planned, added)
    };
    for cell in &fresh {
        open_overview_cell(app, shared, cell);
    }
    for cell in &cells {
        let label = pending_key(cell);
        let closable = can_close_cell(cell, payload);
        if let Some(view) = app.get_webview(&label) {
            let _ = view.eval(&set_cell_closable_js(closable));
        }
    }
    if !fresh.is_empty() {
        if let Err(e) = relayout_overview(app, shared) {
            eprintln!("全览重排失败：{e}");
        }
        emit_overview(app, shared);
    }
}

/// 关掉一个已结束会话的格子。进行中的会话不允许关（会被下一轮同步补回来）。
#[cfg(desktop)]
fn close_overview_cell(app: &AppHandle, shared: &Shared, label: &str) -> Result<(), String> {
    let (cell, snapshot) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        (
            st.overview.iter().find(|c| pending_key(c) == label).cloned(),
            st.sessions_snapshot.clone(),
        )
    };
    let Some(cell) = cell else {
        return Err(generated::i18n::t("这个分区不在全览里", &[]));
    };
    if !can_close_cell(&cell, &snapshot) {
        return Err(generated::i18n::t("会话还在进行中，等它结束再关", &[]));
    }
    {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        st.overview.retain(|c| pending_key(c) != label);
        st.overview_closed.push(label.to_string());
        st.pending_sessions.remove(label);
    }
    if let Some(view) = app.get_webview(label) {
        let _ = view.hide();
    }
    if let Err(e) = relayout_overview(app, shared) {
        eprintln!("全览重排失败：{e}");
    }
    emit_overview(app, shared);
    Ok(())
}

/// 退出全览：清状态、收起所有全览格、回到单屏、广播空表。
#[cfg(desktop)]
fn exit_overview(app: &AppHandle, shared: &Shared) {
    let labels = {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        st.overview_edges.clear();
        overview_labels(&std::mem::take(&mut st.overview))
    };
    for label in &labels {
        if let Some(view) = app.get_webview(label) {
            let _ = view.hide();
        }
    }
    if !labels.is_empty() {
        if let Some((id, ch)) = shared.lock().unwrap_or_else(|e| e.into_inner()).active.clone() {
            let keep = view_label(&id, &ch);
            hide_views_except(app, std::slice::from_ref(&keep));
            if let Some(view) = app.get_webview(&keep) {
                let _ = view.show();
            }
        } else {
            hide_views(app);
        }
        emit_overview(app, shared);
        refresh_bars(app, shared);
    }
}

// ---------- 会话全览命令（桌面实现 / 移动端空实现） ----------

#[cfg(desktop)]
#[tauri::command]
fn overview_all(app: AppHandle, state: tauri::State<Shared>) -> Result<Vec<String>, String> {
    enter_overview(&app, state.inner())
}

#[cfg(desktop)]
#[tauri::command]
fn overview_exit(app: AppHandle, state: tauri::State<Shared>) {
    exit_overview(&app, state.inner());
}

#[cfg(desktop)]
#[tauri::command]
fn overview_state(state: tauri::State<Shared>) -> Vec<String> {
    overview_labels(&state.lock().unwrap_or_else(|e| e.into_inner()).overview)
}

#[cfg(desktop)]
#[tauri::command]
fn overview_layout(state: tauri::State<Shared>) -> serde_json::Value {
    let st = state.lock().unwrap_or_else(|e| e.into_inner());
    let labels = overview_labels(&st.overview);
    overview_layout_payload(&labels, &st.overview_edges)
}

#[cfg(desktop)]
#[tauri::command]
fn overview_resize(
    app: AppHandle,
    state: tauri::State<Shared>,
    index: usize,
    fraction: f64,
) -> Result<serde_json::Value, String> {
    let (labels, mut edges) = {
        let st = state.lock().unwrap_or_else(|e| e.into_inner());
        (overview_labels(&st.overview), st.overview_edges.clone())
    };
    if labels.is_empty() {
        return Err(generated::i18n::t("当前不在会话全览", &[]));
    }
    let (cols, _) = grid_shape(labels.len());
    edges = effective_split_edges(&edges, cols);
    if index >= edges.len() {
        return Ok(overview_layout_payload(&labels, &edges));
    }
    let min_fraction = (SPLIT_MIN_CELL_PX / split_logical_width(&app)).min(0.45);
    edges[index] = clamp_edge(&edges, index, fraction, min_fraction);
    {
        state.lock().unwrap_or_else(|e| e.into_inner()).overview_edges = edges.clone();
    }
    set_grid_bounds(&app, &labels, &edges)?;
    let payload = overview_layout_payload(&labels, &edges);
    shell_api::shell_emit(crate::shell_config::event::KIND_OVERVIEWLAYOUT, &payload);
    Ok(payload)
}

#[cfg(mobile)]
#[tauri::command]
fn overview_all(_app: AppHandle, _state: tauri::State<Shared>) -> Result<Vec<String>, String> {
    Err(generated::i18n::t("手机上没有会话全览", &[]))
}

#[cfg(mobile)]
#[tauri::command]
fn overview_exit(_app: AppHandle, _state: tauri::State<Shared>) {}

#[cfg(mobile)]
#[tauri::command]
fn overview_state(_state: tauri::State<Shared>) -> Vec<String> {
    Vec::new()
}

#[cfg(mobile)]
#[tauri::command]
fn overview_layout(_state: tauri::State<Shared>) -> serde_json::Value {
    serde_json::json!({ "labels": Vec::<String>::new(), "edges": Vec::<f64>::new(), "gap": 0, "minCell": 0, "cols": 0, "rows": 0 })
}

#[cfg(mobile)]
#[tauri::command]
fn overview_resize(
    _app: AppHandle,
    _state: tauri::State<Shared>,
    _index: usize,
    _fraction: f64,
) -> Result<serde_json::Value, String> {
    Err(generated::i18n::t("手机上没有会话全览", &[]))
}


/// 把 `labels` 按 `edges`（归一化）横铺窗口，边界处留出 `SPLIT_GAP` 的缝放分割条。
///
/// - **必须用逻辑像素**：`add_child` / `set_bounds` 接受 `Position`/`Size` 枚举，
///   混用物理像素在高 DPI 屏上会让第 2 格起的位置偏掉（每格偏 1.25 倍）。
/// - **最后一格吃掉余数**：避免累加浮点误差在右边留下 1–2px 的缝。
/// - **尺寸变了要重排**：窗口 resize / 换显示器改 DPI 都会让旧布局失效，
///   由 `relayout_split` 反复调用本函数；edges 是归一化的，缩放后比例不变。
#[cfg(desktop)]
fn set_split_bounds(app: &AppHandle, labels: &[String], edges: &[f64]) -> Result<(), String> {
    if labels.is_empty() {
        return Ok(());
    }
    let shared = app.try_state::<Shared>().map(|s| s.inner().clone())
        .ok_or_else(|| generated::i18n::t("找不到共享状态", &[]))?;
    let (sx, sy, sw, sh) = stage_rect(app, &shared);
    let cells = split_bounds(
        sw,
        sh,
        &effective_split_edges(edges, labels.len()),
        SPLIT_GAP,
    );
    for (label, (x, y, w, h)) in labels.iter().zip(cells) {
        let Some(view) = app.get_webview(label) else { continue };
        view.set_position(LogicalPosition::new(sx + x, sy + y))
            .map_err(|e| generated::i18n::t("分屏定位失败：{e}", &[("e", &e.to_string())]))?;
        view.set_size(LogicalSize::new(w, h))
            .map_err(|e| generated::i18n::t("分屏改尺寸失败：{e}", &[("e", &e.to_string())]))?;
        if shell_context_blocks(&shared) {
            let _ = view.hide();
        } else {
            let _ = view.show();
        }
    }
    Ok(())
}

/// 退出分屏：清空分屏表，把页面尺寸恢复成铺满窗口，只留当前这格可见。
#[cfg(desktop)]
fn exit_split(app: &AppHandle, shared: &Shared) {
    // 分屏和会话全览互斥：任何「回单屏」的出口都顺便把全览收掉。
    exit_overview(app, shared);
    let labels: Vec<String> = {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        st.split_edges.clear();
        std::mem::take(&mut st.split)
    };
    // 退出分屏后回到单屏：远程页只占本地壳的会话区，不铺满整窗。
    if let Some(shared) = app.try_state::<Shared>().map(|s| s.inner().clone()) {
        let (sx, sy, sw, sh) = stage_rect(app, &shared);
        for label in &labels {
            if let Some(view) = app.get_webview(label) {
                let _ = view.set_position(LogicalPosition::new(sx, sy));
                let _ = view.set_size(LogicalSize::new(sw, sh));
            }
        }
    }
    // 分屏结束后回到单屏语义：只留当前 active 那格，其余收起
    if let Some((id, ch)) = shared.lock().unwrap_or_else(|e| e.into_inner()).active.clone() {
        let keep = view_label(&id, &ch);
        hide_views_except(app, std::slice::from_ref(&keep));
        if let Some(view) = app.get_webview(&keep) {
            let _ = view.show();
        }
    } else {
        hide_views(app);
    }
    // 通知前端（列表页可能还开着）：分屏表已经空了，按钮该变回「一键分屏」。
    // 只有真的退出了分屏才广播——否则每次点胶囊都会白推一条空事件。
    if !labels.is_empty() {
        shell_api::shell_emit(crate::shell_config::event::KIND_SPLIT, &serde_json::json!({ "labels": Vec::<String>::new() }));
        shell_api::shell_emit(crate::shell_config::event::KIND_SPLITLAYOUT, &split_layout_payload(&[], &[]));
        // 退出分屏后，那些还活着的页面底栏要从「分屏瘦身形态」切回完整形态。
        refresh_bars(app, shared);
    }
}

/// 让每个已存在的电脑页面重跑一次工具条注入。
///
/// `INJECT_JS` 开头有 `if (#__pocket_bar) return`，所以重复注入不会重建 DOM；
/// 但 `inject_bar` 在末尾附了一段独立的 `__pocketSetSplit(...)` 调用，
/// 进/退分屏时必须靠它把底栏形态切过去。新建的页面由 on_page_load 自己覆盖。
#[cfg(desktop)]
fn refresh_bars(app: &AppHandle, shared: &Shared) {
    for (label, view) in app.webviews() {
        if label.starts_with("pocket-") {
            inject_bar(app, shared, &view);
        }
    }
}

/// 往某个页面上重画胶囊条（切过去之后「当前」高亮要跟上）。
fn inject_bar(app: &AppHandle, shared: &Shared, webview: &tauri::Webview) {
    // 壳体组成的单一决策点：桌面壳形态注入完整 facade；安卓原生壳形态只显示
    // 干净 DSH 网页，顶栏/抽屉/底栏由 Kotlin View 画。NATIVE_SHELL_CSS 仅作兜底。
    if !shell_api::shell_form_injects_desktop_facade(shell_api::shell_form()) {
        return;
    }
    // 每格身份只能从自己的 label 推：分屏格 pocket-{id}-{channel} 走 parse_view_label，
    // 全览格 pocket-ov-{id}-{channel}-{hash} 从 st.overview 里按 label 找回 OverviewCell。
    // 退回 st.active 会让全览里每一格都画成「当前那台」的工具条。
    let label = webview.label().to_string();
    let (servers, active_id, channel, status, snapshot, update, cell_label, grid_label, closable) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        let (id, ch, cell_label, closable) = if is_overview_label(&label) {
            match st.overview.iter().find(|c| pending_key(c) == label) {
                Some(cell) => (
                    cell.server_id.clone(),
                    cell.channel.clone(),
                    label.clone(),
                    can_close_cell(cell, &st.sessions_snapshot),
                ),
                None => return, // 这个格子已经被关掉了
            }
        } else {
            let (id, ch) = match parse_view_label(&label) {
                Some(v) => v,
                None => match &st.active {
                    Some((id, ch)) => (id.clone(), ch.clone()),
                    None => return,
                },
            };
            (id, ch, String::new(), false)
        };
        // 退出键只在分屏 / 全览格里出现。单屏页的 label（main 或普通机器页）不带它，
        // Rust 侧再复核一次 label 属于当前布局，页面伪造无效。
        let in_layout = is_overview_label(&label) || st.split.iter().any(|l| l == &label);
        (
            st.servers.clone(),
            id,
            ch,
            st.status.clone(),
            st.sessions_snapshot.clone(),
            st.update_info.clone(),
            cell_label,
            if in_layout { label.clone() } else { String::new() },
            closable,
        )
    };
    if !servers.iter().any(|s| s.id == active_id) {
        return; // 这台已经被删了
    }
    let origin = app_origin(app);
    let version = app.package_info().version.to_string();
    let script = control_bar(
        &servers, &active_id, &channel, &status, &origin, &snapshot, &update, &version,
        &cell_label, &grid_label,
    );
    // 分屏状态在页面生命周期里会变（进分屏 / 退分屏），而注入是幂等的
    // （`#__pocket_bar` 已存在就直接 return），所以状态不能只靠模板替换传进去。
    // 改成每次重画时调一次运行时钩子，由它自己切 DOM 形态。
    let split = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        st.split.iter().any(|l| l == &label)
    };
    let mut script = format!(
        "{}\n;(function(){{var f=window.__pocketSetSplit;if(f)try{{f({});}}catch(e){{}}}})();",
        script, split
    );
    // 全览格补一轮「关闭分区」可用态：会话进行中时按钮必须禁用，
    // 关掉会被下一轮 sync_overview 立刻补回来，反而闪一下。
    if !cell_label.is_empty() {
        script.push('\n');
        script.push_str(&set_cell_closable_js(closable));
    }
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
    // 本地设置页或弹窗占屏时，连自动续会话这类异步路径也不许把 WebView 抬到前面。
    if shell_context_blocks(shared) {
        if let Some(view) = app.get_webview(label) {
            let (sx, sy, sw, sh) = stage_rect(app, shared);
            let _ = view.set_position(LogicalPosition::new(sx, sy));
            let _ = view.set_size(LogicalSize::new(sw, sh));
            let _ = view.hide();
        }
        return Ok(());
    }
    // 分屏期间点某一格：**不退出分屏、也不把别的格藏起来**——那等于把分屏拆了。
    // 只把这格聚焦，并重画它的胶囊条（当前高亮要跟上）。
    let (in_split, in_overview) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        (
            st.split.iter().any(|l| l == label),
            st.overview.iter().any(|c| pending_key(c) == label),
        )
    };
    if in_split || in_overview {
        if let Some(view) = app.get_webview(label) {
            let _ = view.show();
            let _ = view.set_focus();
            inject_bar(app, shared, &view);
        }
        return Ok(());
    }
    // 在分屏里点了「不在分屏里」的另一台：先拆掉分屏再单屏显示。
    // 不拆的话 split 表还记着那几格，而它们已经被 hide_views 藏起来了，
    // 状态和画面就对不上了（再点「退出分屏」会去恢复一堆看不见的页面）。
    if !shared.lock().unwrap_or_else(|e| e.into_inner()).split.is_empty() {
        exit_split(app, shared);
    }
    if !shared.lock().unwrap_or_else(|e| e.into_inner()).overview.is_empty() {
        exit_overview(app, shared);
    }
    hide_views(app);
    let view = app
        .get_webview(label)
        .ok_or_else(|| generated::i18n::t("窗口还没准备好", &[]))?;
    // 已有页面再次激活时也要重铺到会话区：本地壳的抽屉可能开合过，
    // stage 矩形会变；不重铺就会盖住竖条与抽屉。
    let (sx, sy, sw, sh) = stage_rect(app, shared);
    let _ = view.set_position(LogicalPosition::new(sx, sy));
    let _ = view.set_size(LogicalSize::new(sw, sh));
    view.show().map_err(|e| e.to_string())?;
    let _ = view.set_focus();
    touch_view_lru(app, shared, label);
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
    open_view_labeled(app, shared, &label, id, channel, url)
}

/// 和 open_view 一样，但 webview 的 label 由调用方给（会话全览一格一个 label）。
fn open_view_labeled(
    app: &AppHandle,
    shared: &Shared,
    label: &str,
    _id: &str,
    _channel: &str,
    url: &str,
) -> Result<(), String> {
    if app.get_webview(label).is_some() {
        return activate_view(app, shared, label);
    }

    #[cfg(desktop)]
    {
        // 建 webview 会阻塞等主线程；命令可能就跑在主线程上，所以丢到后台线程去建。
        let app = app.clone();
        let shared = shared.clone();
        let label = label.to_string();
        let url = url.to_string();
        std::thread::spawn(move || {
            let window = match app.get_window("main").or_else(|| app.windows().values().next().cloned()) {
                Some(w) => w,
                None => return,
            };
            let _size = window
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
                    // 抽屉里点「别的电脑的会话」时带着会话 id：切过去之后要直接打开它，
                    // 否则用户点的是一个会话、看到的是那台电脑的默认页。
                    let want_session = target
                        .query_pairs()
                        .find(|(k, _)| k == "session")
                        .map(|(_, v)| v.to_string());
                    // 全览格底栏「关闭分区」带上格子 label：Rust 复核会话已结束才真关。
                    let want_label = target
                        .query_pairs()
                        .find(|(k, _)| k == "label")
                        .map(|(_, v)| v.to_string());
                    let app = nav_app.clone();
                    let shared = nav_shared.clone();
                    std::thread::spawn(move || match host.as_str() {
                        // 回列表 = 退出分屏：否则下次进来还停在分屏，而用户已经回到列表了
                        "list" => {
                            exit_split(&app, &shared);
                            hide_views(&app);
                        }
                        // 分屏 / 全览每格的退出键：退出整套布局，并把主窗口落到点下去的那格会话。
                        "exit-grid" => {
                            let clicked = want_label.clone().unwrap_or_default();
                            let target = {
                                let st = shared.lock().unwrap_or_else(|e| e.into_inner());
                                resolve_grid_exit_target(&st, &clicked, want_session.as_deref())
                            };
                            if let Some((id, ch, sid, ws)) = target {
                                // 先写导航权威：产物/SSE 订阅与抽屉都跟着这一格，
                                // exit_split 按派生的 active 收拢时也不会落到别的机器。
                                sync_nav_target_for_injected_session(&shared, &id, &sid, &ws, &ch);
                                exit_split(&app, &shared);
                                // 全览格 label 不在 st.split 里，不能靠 active 猜——显式留被点的那格。
                                hide_views_except(&app, std::slice::from_ref(&clicked));
                                if let Some(view) = app.get_webview(&clicked) {
                                    let _ = view.show();
                                    let _ = view.set_focus();
                                    // 退出分屏格后重铺到会话区矩形，不盖住本地壳。
                                    if let Some(sh) = app.try_state::<Shared>().map(|s| s.inner().clone()) {
                                        let (sx, sy, sw, sh) = stage_rect(&app, &sh);
                                        let _ = view.set_position(LogicalPosition::new(sx, sy));
                                        let _ = view.set_size(LogicalSize::new(sw, sh));
                                    }
                                    // 退出后这格不再是全览/分屏格，把注入时挂的两枚标记清掉。
                                    let _ = view.eval(r#"document.documentElement.removeAttribute('data-pocket-cell');var f=window.__pocketSetSplit;if(f)try{f(false)}catch(e){}"#);
                                    let _ = view.eval(&open_session_js(&sid, &ws));
                                }
                                show_main(app);
                            }
                        }
                        "switch" => {
                            if let Some(id) = want {
                                // 先记下「切过去要打开哪个会话」：页面加载完再消费，
                                // 冷启动/换机器时立刻 eval 会打在还没有会话列表的空白页上。
                                if let Some(sid) = want_session.clone() {
                                    let ch = shared
                                        .lock()
                                        .unwrap()
                                        .status
                                        .get(&id)
                                        .and_then(|st| {
                                            line::LineId::PREFERENCE
                                                .iter()
                                                .copied()
                                                .find(|l| st.ok_for(*l))
                                        })
                                        .map_or("lan", |l| l.as_str());
                                    shared
                                        .lock()
                                        .unwrap()
                                        .pending_sessions
                                        .insert(view_label(&id, ch), sid);
                                }
                                let _ = connect_to(&app, shared, &id, None, false, false, None, None);
                            }
                        }
                        // 抽屉底部的两个入口：收起会话页、亮出 App，再让本地页自己切那一屏。
                        // 只做视图切换，不重新加载——用户回来时会话还在原处。
                        "settings" | "add" => {
                            exit_split(&app, &shared);
                            hide_views(&app);
                            open_app_view_in_app(&app, host.as_str());
                            show_main(app);
                        }
                        "close-cell" => {
                            if let Some(cell) = want_label {
                                if let Err(e) = close_overview_cell(&app, &shared, &cell) {
                                    eprintln!("关闭分区失败：{e}");
                                }
                            }
                        }
                        _ => {}
                    });
                    false
                },
            )
            // document start 就补内建，比 on_page_load 的 eval 更早，
            // 页面自己的模块在建对象时拿到的一定是补好的版本。
            .initialization_script(POLYFILL_JS);
            let (sx, sy, sw, sh) = stage_rect(&app, &shared);
            match window.add_child(builder, LogicalPosition::new(sx, sy), LogicalSize::new(sw, sh)) {
                Ok(view) => {
                    // 分屏期间新建的页面：`enter_split` 会**预先**把 label 写进 split 表，
                    // 所以这里只要发现自己在表里，就重排一次让新格就位。
                    let (in_split, splitting, in_overview, overviewing) = {
                        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
                        (
                            st.split.iter().any(|l| l == &label),
                            !st.split.is_empty(),
                            st.overview.iter().any(|c| pending_key(c) == label),
                            !st.overview.is_empty(),
                        )
                    };
                    if in_overview {
                        let _ = view.show();
                        if let Err(e) = relayout_overview(&app, &shared) {
                            eprintln!("{e}");
                        }
                        touch_view_lru(&app, &shared, &label);
                        return;
                    }
                    if in_split {
                        let _ = view.show();
                        if let Err(e) = relayout_split(&app, &shared) {
                            eprintln!("{e}");
                        }
                        touch_view_lru(&app, &shared, &label);
                        return;
                    }
                    if splitting || overviewing {
                        // 分屏进行中、但这一格不在分屏里（用户从别处打开了另一台）：
                        // 不要让它盖满整屏把分屏顶掉，先收起来，等用户显式切过来。
                        let _ = view.hide();
                        touch_view_lru(&app, &shared, &label);
                        return;
                    }
                    hide_views(&app);
                    if shell_context_blocks(&shared) {
                        // 自动续会话可能晚于设置页落地：建好了也先藏着。
                        let _ = view.hide();
                    } else {
                        let _ = view.show();
                        let _ = view.set_focus();
                    }
                    // 建完立刻登记并做 LRU 淘汰：改前这里只 show，从不管池子上限。
                    touch_view_lru(&app, &shared, &label);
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
            .ok_or_else(|| generated::i18n::t("找不到主窗口", &[]))?;
        if SUPPRESS_WEB_NAV.load(Ordering::Relaxed) {
            crate::native_log::log("原生模式：已登记导航权威，跳过网页加载");
            return Ok(());
        }
        let target = Url::parse(url).map_err(|e| generated::i18n::t("地址不合法：{e}", &[("e", &e.to_string())]))?;
        if let Err(e) = webview.navigate(target) {
            eprintln!("navigate failed: {e}");
        }
        return Ok(());
    }

    #[allow(unreachable_code)]
    Ok(())
}

/// 断线/重启恢复（issue：关掉或重启 dsh web 后 pocket 静默死亡）：
/// 对**正在使用**的这条线路重新导航一次，把僵死的页面救回来。
///
/// 为什么不能直接复用 `connect_to` / `open_view`：那两条路在 desktop 上发现 webview 已存在时
/// 只会 `activate_view`（重注底栏、不重载页面），救不了停在 401 的页面。这里直接 `navigate`
/// 到带 PIN 的 fresh 地址，服务端重新种 cookie，页面重新认证。导航会触发 `on_page_load`，
/// 底栏由 `inject_bar` 自动重注，无需额外处理。
fn recover_active_view(app: &AppHandle, id: &str, channel: &str, url: &str) {
    // 只有桌面分支按 id + channel 算 label；手机分支走统一决策纯函数。
    #[cfg(mobile)]
    let _ = (id, channel);
    #[cfg(desktop)]
    {
        let label = view_label(id, channel);
        if let Some(view) = app.get_webview(&label) {
            match Url::parse(url) {
                Ok(parsed) => {
                    // 同一个 origin 就不导航：页面的 SSE / WebSocket 自己会重连，
                    // 导航一次等于整页重载，草稿和滚动位置全丢。只有必须换 origin
                    //（内网 ↔ 中转 / Tailcat）时才值得付这个代价。
                    if view.url().map(|cur| same_origin(&cur, &parsed)).unwrap_or(false) {
                        return;
                    }
                    let _ = view.navigate(parsed);
                }
                Err(e) => eprintln!("recover navigate failed (bad url): {e}"),
            }
        }
        return;
    }

    #[cfg(mobile)]
    {
        // 移动端是单 webview。恢复导航前先过统一决策纯函数 decide_recovery_navigation：
        // 只有当前确实停在远程页、且目标跨 origin 时才整页重载救 401。
        // 旧代码只判 scheme + same_origin，把原生本地页 http://tauri.localhost/ 也当成
        // 远程页（它也是 http），后台断线恢复时跨源导航走，用户看到「在原生页看着看着
        // 自动变回网页，而顶栏按钮还显示网页（其实在 native）」。现在页面分类由纯函数
        // 说了算，本地 app 页 / about:blank / 取不到地址一律不动。
        let webview = app
            .get_webview_window("main")
            .or_else(|| app.webview_windows().values().next().cloned());
        if let Some(w) = webview {
            let cur = w.url().ok().map(|u| u.to_string());
            if let Some(target) = view_state::decide_recovery_navigation(
                cur.as_deref(),
                url,
                view_state::LOCAL_APP_HOST,
            ) {
                match Url::parse(&target) {
                    Ok(parsed) => {
                        let _ = w.navigate(parsed);
                    }
                    Err(e) => eprintln!("recover navigate failed (bad url): {e}"),
                }
            }
        }
    }
}

/// 一键分屏：把地址簿里**每台电脑**各取一条可用线路，横向等分铺满窗口。
///
/// 为什么不走 `connect_to`：那条路为了「打开就一定连得上」要做并发探测 + 密码预检，
/// 每台最坏 3 秒；6 台串起来用户要盯着转圈十几秒，而分屏的语义是「把已经配好的都摆出来」。
/// 这里直接用后台轮询已经探到的状态挑线路，没探到的按内网优先兜底，
/// 真正的可达性由每个页面自己报错——那比一个转圈的总遮罩有用得多。
#[cfg(desktop)]
fn enter_split(app: &AppHandle, shared: &Shared) -> Result<Vec<String>, String> {
    exit_overview(app, shared);
    let (servers, status) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        (st.servers.clone(), st.status.clone())
    };
    if servers.is_empty() {
        return Err(generated::i18n::t("还没有添加电脑", &[]));
    }
    let picked: Vec<(String, String, String)> = servers
        .iter()
        .take(SPLIT_MAX)
        .filter_map(|s| {
            let ls = status.get(&s.id);
            // 线路优先级：先按选线顺序取「探测说通」的，再退到「配了地址」的。
            // 三条线统一走 LineId，不再二分——否则 Tailcat 通着也用不上。
            let has_url = |l: line::LineId| entry_url(s, l.as_str()).is_some();
            let ok_line = line::LineId::PREFERENCE
                .iter()
                .copied()
                .find(|l| ls.map(|x| x.ok_for(*l)).unwrap_or(false) && has_url(*l));
            let any_line = line::LineId::PREFERENCE.iter().copied().find(|l| has_url(*l));
            let line = ok_line.or(any_line)?;
            let ch = line.as_str();
            let url = entry_url(s, ch)?;
            Some((s.id.clone(), ch.to_string(), url))
        })
        .collect();
    if picked.is_empty() {
        return Err(generated::i18n::t("这些电脑都还没有填地址", &[]));
    }

    // 先把分屏表写好：`open_view` 新建页面时靠它判断「这一格属于分屏」，
    // 从而走重排而不是铺满整屏。顺序就是横排的从左到右。
    let labels: Vec<String> = picked
        .iter()
        .map(|(id, ch, _)| view_label(id, ch))
        .collect();
    let edges = normalize_edges(labels.len());
    {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        st.split = labels.clone();
        st.split_edges = edges.clone();
    }

    for (id, ch, url) in &picked {
        // 失败不整体回滚：能摆几格就摆几格，用户至少看得到哪台有问题
        if let Err(e) = open_view(app, shared, id, ch, url) {
            eprintln!("分屏打开「{id}」失败：{e}");
        }
    }

    // 已经在内存里的页面不会走「新建后重排」那条分支，这里统一排一次
    set_split_bounds(app, &labels, &edges)?;
    // 已在内存里的页面也不会再触发 on_page_load，得主动把底栏切成分屏形态。
    // 新建的页面由 on_page_load → inject_bar 末尾的 __pocketSetSplit(true) 自己覆盖。
    refresh_bars(app, shared);
    shell_api::shell_emit(crate::shell_config::event::KIND_SPLIT, &serde_json::json!({ "labels": labels }));
    shell_api::shell_emit(crate::shell_config::event::KIND_SPLITLAYOUT, &split_layout_payload(&labels, &edges));
    Ok(labels)
}

/// 打开会话时挑一条「现在就能用」的线路，只读状态、不发请求。
///
/// 按 `LineId::PREFERENCE` 取第一条探测过的通的线，**不再优先 active**。
/// 原因：active 只反映上一次导航，中转入口关掉后缓存里的 `wan_ok` 还是 true，
/// 沿用它会让每一次切会话都先吃一个 503，再等看门狗下一轮才回内网（真机实测 12 秒）。
/// 开会话本来就要下发一次新的导航权威（见 `connect_to` 的 `set_nav_target`），
/// 同一台机器且页面已在眼前时走 `open_session_inner` 的同源注入，根本不经过这里，
/// 所以按偏好重新选线不会把用户正在看的页面换掉。
fn known_line(shared: &Shared, id: &str) -> Option<String> {
    let st = shared.lock().unwrap_or_else(|e| e.into_inner());
    let status = st.status.get(id);
    line::LineId::PREFERENCE
        .iter()
        .copied()
        .find(|l| status.map(|s| s.ok_for(*l)).unwrap_or(false))
        .map(|l| l.as_str().to_string())
}

/// 冷启动时还没有任何探测结论，开会话该先按哪条线走。
/// 内网优先（与 `LineId::PREFERENCE` 一致）；只有确认不能到内网时才先走中转。
pub(crate) fn default_line_without_probe(
    lan_capable: bool,
    has_lan: bool,
    has_wan: bool,
) -> Option<&'static str> {
    if lan_capable && has_lan {
        Some("lan")
    } else if has_wan {
        Some("wan")
    } else if has_lan {
        Some("lan")
    } else {
        None
    }
}

/// 导航拿到 503 后，把这条线当不通，用 `switch::decide` 算该回切到哪条。
/// 纯函数：不读时钟、不碰全局，真机之外也能验「503 不该等看门狗下一轮」。
pub(crate) fn fallback_line_after_nav_failure(
    state: &mut switch::SwitchState,
    at_ms: u64,
    failed: line::LineId,
    status: &LineStatus,
) -> Option<(line::LineId, switch::SwitchReason)> {
    let probes: Vec<switch::Probe> = [
        (line::LineId::Lan, status.lan_ok, visible_ms(status.lan_ms, status.lan_conn_ms)),
        (line::LineId::Relay, status.wan_ok, visible_ms(status.wan_ms, status.wan_conn_ms)),
        (line::LineId::Tailcat, status.tailcat_ok, visible_ms(status.tailcat_ms, status.tailcat_conn_ms)),
    ]
    .into_iter()
    .map(|(line, ok, ms)| switch::Probe { line, ok: ok && line != failed, ms })
    .collect();
    switch::decide(state, at_ms, Some(failed), &probes, false)
}

/// 收到导航 503 时当场换线，不等看门狗下一轮探测（真机实测要等 12 秒）。
/// 只认当前正在用的机器：一条迟到的旧导航不该把新机器换掉。
pub(crate) fn note_nav_failure(
    app: &AppHandle,
    shared: &Shared,
    machine: &str,
    line_name: &str,
    http_status: u64,
) -> bool {
    if http_status != 503 {
        return false;
    }
    let Some(failed) = line::LineId::parse(line_name) else {
        return false;
    };
    let id = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        let id = if machine.trim().is_empty() {
            st.active.as_ref().map(|(id, _)| id.clone()).unwrap_or_default()
        } else {
            machine.trim().to_string()
        };
        if id.is_empty() || st.active.as_ref().map(|(a, _)| a) != Some(&id) {
            return false;
        }
        id
    };
    let (next, reason) = {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        let Some(ls) = st.status.get(&id).cloned() else {
            return false;
        };
        let state = st.switch_state.entry(id.clone()).or_default();
        let Some(decision) = fallback_line_after_nav_failure(state, now_ms(), failed, &ls) else {
            return false;
        };
        // 失败线路当场标死：界面别再把它显示成可用，看门狗下一轮探测再纠正。
        let ls = st.status.entry(id.clone()).or_default();
        match failed {
            line::LineId::Lan => {
                ls.lan_ok = false;
                ls.lan_note = generated::i18n::t("导航 503", &[]);
            }
            line::LineId::Relay => {
                ls.wan_ok = false;
                ls.wan_note = generated::i18n::t("导航 503", &[]);
            }
            line::LineId::Tailcat => {
                ls.tailcat_ok = false;
                ls.tailcat_note = generated::i18n::t("导航 503", &[]);
            }
        }
        decision
    };
    crate::native_log::log(format!(
        "[switch] {id} {}→{} reason={} navigate={}",
        failed.as_str(),
        next.as_str(),
        reason.as_str(),
        !page_on_relay(app)
    ));
    let _ = connect_to(
        app,
        shared.clone(),
        &id,
        Some(next.as_str().to_string()),
        false,
        false,
        None,
        None,
    );
    true
}

/// 导航权威携带的会话 / 工作区从哪来。
/// 打开会话带本次点击的显式身份，优先采用；pending 只服务网页模式交接，
/// 原生模式关掉了页面加载，那张只写表不能被当成导航权威。
fn resolve_nav_identity(explicit: Option<(&str, &str)>, st: &AppState) -> (String, String) {
    if let Some((session, workspace)) = explicit {
        return (session.to_string(), workspace.to_string());
    }
    let sess = st.pending_sessions.values().next().cloned().unwrap_or_default();
    let ws = st.pending_workspaces.values().next().cloned().unwrap_or_default();
    (
        sess.strip_prefix(PENDING_NEW_SESSION_PREFIX).unwrap_or(&sess).to_string(),
        ws,
    )
}

/// `did_navigate` 回传「这次到底导没导航」。caller 靠它决定是否自己消费 pending：
/// 导航了就交给新页的 on_page_load；没导航（页面已在回环口）才自己 eval。
/// 事后重查 `page_on_relay(app)` 不行——导航是异步的，返回那一刻页面可能已经变了。
pub(crate) fn connect_to(
    app: &AppHandle,
    shared: Shared,
    id: &str,
    channel: Option<String>,
    desktop_layout: bool,
    probe_lines: bool,
    did_navigate: Option<&mut bool>,
    explicit_identity: Option<(&str, &str)>,
) -> Result<String, String> {
    let server = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        st.servers.iter().find(|s| s.id == id).cloned().ok_or_else(|| generated::i18n::t("电脑不存在", &[]))?
    };

    // 打开会话（probe_lines = false）不重新选线：状态里已经有结论，直接沿用现在这条。
    // 选线是看门狗与状态推送的职责——点开一个会话不该再白等一轮探测。
    let channel = if probe_lines { channel } else { channel.or_else(|| known_line(&shared, id)) };

    // 已经打开过的页面：直接切过去（状态、滚动位置都还在），不必再探测或验密码
    #[cfg(desktop)]
    {
        let wanted = channel.clone().unwrap_or_default();
        // 三条线都要找：漏了 tailcat 的话，从 Tailcat 打开的页再点同一台机器
        // 会认不出已有视图，重新走一遍探测与验密码。
        for ch in ["lan", "relay", "tailcat"] {
            if !wanted.is_empty() && wanted != ch {
                continue;
            }
            let label = view_label(id, ch);
            if app.get_webview(&label).is_some() {
                activate_view(app, &shared, &label)?;
                {
                    let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
                    st.active = Some((id.to_string(), ch.to_string()));
                }
                // 状态没变就别推（改前这里无条件 emit，切一次机器就一次全量广播）
                emit_status_if_changed(&app, &shared);
                return Ok(String::new());
            }
        }
    }

    let notify = |stage: &str, text: String| {
        shell_api::shell_emit(
            crate::shell_config::event::KIND_POCKET___PROGRESS,
            &serde_json::json!({ "id": id, "stage": stage, "text": text }),
        );
    };

    // 每一步都往界面推一句：探测最长 3 秒，用户必须知道「现在在等什么」。
    notify("start", generated::i18n::t("正在连接「{name}」…", &[("name", &server.name)]));
    if probe_lines {
        report_open_progress(&app, "probe", generated::i18n::t("探测线路：内网 / 中转 / Tailcat", &[]));
    } else {
        // 打开会话这条路不探测：线路刚测过、密码刚验过，再问一遍就是白等一次往返。
        let label = channel
            .as_deref()
            .and_then(line::LineId::parse)
            .map(|l| l.label())
            .unwrap_or_else(|| generated::i18n::t("已知线路", &[]));
        report_open_progress(&app, "connect", generated::i18n::t("当前网络：{label}", &[("label", &label)]));
    }

    // 「打开」改前最坏要串三刀、每刀 3 秒：探内网 3s → 验本线路密码 3s →
    // 验另一条线密码 3s，一次点击白等最多 9 秒，中途还没有任何取消手段。
    // 现在把这三件事一起并发丢出去，最坏只剩一刀（3s）；整体再由
    // CONNECT_DEADLINE_MS 兜一条总时限，超了就不再追加等待。
    let want_probe_lan = probe_lines && channel.is_none() && !server.lan_url.trim().is_empty();
    let lan_capable = if want_probe_lan {
        lan_capable_now(&shared.lock().unwrap_or_else(|e| e.into_inner()))
    } else {
        true
    };
    let probe_lan = want_probe_lan && lan_capable;
    let precheck_started = std::time::Instant::now();

    // 探内网 + 三条线的预检一起并发抛出，谁先回就先收谁；
    // 但决定走哪条线后要等齐「本线 + 回退线」两份密码结论再收尾，
    // 否则本线密码作废时不知道另一条线能不能退。整体仍由 CONNECT_DEADLINE_MS 兜底。
    // （改前用 thread::scope 一次性 join 全部：内网 50ms 就通了，也要等公网那条
    //  探到 3 秒超时——手机点「打开」最常见的等待就这么来的。）
    let (tx, rx) = std::sync::mpsc::channel::<Precheck>();
    let mut pending = 0usize;
    // 线路名走 LineId：`wan` 只是中转的老线上名，Tailcat 也吃中转那套地址与密码。
    let pin_expected = |ch: &str| {
        let (base, pin) = match line::LineId::parse(ch) {
            Some(line::LineId::Lan) => (&server.lan_url, &server.lan_pin),
            _ => (&server.wan_url, &server.wan_pin),
        };
        !(base.trim().is_empty() || pin.trim().is_empty())
    };
    let expected_lan = pin_expected("lan");
    let expected_wan = pin_expected("relay");
    if probe_lan {
        pending += 1;
        let tx = tx.clone();
        let u = server.lan_url.clone();
        std::thread::spawn(move || {
            let (ok, ms, _) = probe(&u);
            let _ = tx.send(Precheck::LanProbe(ok, ms));
        });
    }
    if probe_lines {
        // 三条线都发预检，但结果各回各的槽：Tailcat 没有独立 PIN 探测，
        // 它的 None 只落 tailcat 槽，不能覆盖 Relay 拿到的 WAN PIN 结论。
        // 打开会话这条路不预检：密码刚验过，链路刚通过；再问一遍就是白等一次往返。
        for ch in ["lan", "relay", "tailcat"] {
            if !pin_expected(ch) {
                continue;
            }
            pending += 1;
            let tx = tx.clone();
            let s = server.clone();
            std::thread::spawn(move || {
                let v = pin_line_valid(&s, ch);
                let _ = tx.send(match ch {
                    "lan" => Precheck::PinLan(v),
                    "relay" => Precheck::PinWan(v),
                    _ => Precheck::PinTailcat(v),
                });
            });
        }
    }
    drop(tx);

    let mut lan_probe: Option<(bool, u64)> = None;
    // 结论与「到没到」分开记：None 结论代表「问不出来」，不能当成密码错。
    let mut verdicts = PinVerdicts::default();
    let mut got = 0usize;
    loop {
        let decided: Option<&str> = match channel.as_deref() {
            Some(c) => Some(c),
            // 没指定线路：内网探通了就走内网，否则走公网
            None => match lan_probe {
                Some((true, _)) => Some("lan"),
                Some((false, _)) => Some("wan"),
                None if !probe_lan => Some("wan"),
                None => None, // 还在等内网探测
            },
        };
        if let Some(ch) = decided {
            let probe_ready = channel.is_some() || !probe_lan || lan_probe.is_some();
            let expected = if line_uses_wan_pin(ch) { expected_wan } else { expected_lan };
            if precheck_verdicts_ready(ch, probe_ready, expected_lan, expected_wan, &verdicts)
                || !expected
            {
                break;
            }
        }
        if got >= pending {
            break;
        }
        let left = Duration::from_millis(CONNECT_DEADLINE_MS)
            .saturating_sub(precheck_started.elapsed());
        if left.is_zero() {
            break;
        }
        match rx.recv_timeout(left) {
            Ok(pre) => {
                if let Precheck::LanProbe(ok, ms) = &pre {
                    lan_probe = Some((*ok, *ms));
                }
                apply_precheck(&mut verdicts, pre);
                got += 1;
            }
            Err(_) => break,
        }
    }
    let lan_probe = lan_probe.unwrap_or((false, 0));
    // Tailcat 与 Relay 共用 WAN PIN：Tailcat 自己没有独立结论，
    // 用 Relay 那一路的 verdict 判断轮换后的密码还能不能用。
    let pin_of = |ch: &str| {
        if line_uses_wan_pin(ch) {
            verdicts.wan
        } else {
            verdicts.lan
        }
    };

    // 第三条线路的入口在探测状态里（Kotlin 上报的回环端口），不在地址簿。
    // 页面地址统一走 `view_entry`：有中继就停在回环口，没有才直连该线路。
    let tailcat_base = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        st.status.get(id).map(|s| s.tailcat_base.clone()).unwrap_or_default()
    };
    let (mut chosen, mut url) = match channel.as_deref() {
        Some(c) => (c.to_string(), view_entry(&server, c, &tailcat_base).ok_or_else(|| generated::i18n::t("没有配置{line}地址", &[("line", &line_label(line::LineId::parse(c)))]))?),
        None => {
            let mut picked = None;
            if want_probe_lan {
                if !lan_capable {
                    // 手机走蜂窝/离线：内网一定不可达，别让用户白等 3 秒超时
                    notify("lan-fail", generated::i18n::t("没连 Wi-Fi，直接走公网…", &[]));
                } else {
                    notify("lan", generated::i18n::t("正在探测内网…", &[]));
                    report_open_progress(&app, "probe", generated::i18n::t("正在探测内网…", &[]));
                    if lan_probe.0 {
                        picked = Some(("lan".to_string(), lan_probe.1));
                    } else {
                        notify("lan-fail", generated::i18n::t("内网不通，改试公网…", &[]));
                        report_open_progress(&app, "probe", generated::i18n::t("内网不通，改试公网…", &[]));
                    }
                }
            }
            match picked {
                Some((c, ms)) => {
                    let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
                    let mut ls = st.status.get(id).cloned().unwrap_or_default();
                    ls.channel = c.clone();
                    ls.reachable = true;
                    ls.ms = ms;
                    ls.lan_ok = true;
                    ls.lan_ms = ms;
                    st.status.insert(id.to_string(), ls);
                    (c, view_entry(&server, "lan", &tailcat_base).unwrap())
                }
                None => {
                    // 冷启动时 status 还是 offline，known_line 取不到结论就会走到这里。
                    // 原实现一上来就挑 wan：中转入口没开时第一次切会话必吃 503，
                    // 再等看门狗十几秒才回内网。按选线偏好先试内网，蜂窝上才先走中转。
                    let lan_capable_now = shared
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .lan_capable;
                    let has_lan = view_entry(&server, "lan", &tailcat_base).is_some();
                    let has_wan = view_entry(&server, "wan", &tailcat_base).is_some();
                    match default_line_without_probe(lan_capable_now, has_lan, has_wan) {
                        Some("lan") => {
                            let url = view_entry(&server, "lan", &tailcat_base).unwrap();
                            notify("lan", generated::i18n::t("线路还没探到，先按内网打开…", &[]));
                            ("lan".to_string(), url)
                        }
                        Some("wan") => {
                            let url = view_entry(&server, "wan", &tailcat_base).unwrap();
                            notify("wan", generated::i18n::t("正在探测公网…", &[]));
                            report_open_progress(&app, "probe", generated::i18n::t("正在探测公网…", &[]));
                            ("wan".to_string(), url)
                        }
                        _ => return Err(generated::i18n::t("这台电脑没有可用的地址", &[])),
                    }
                }
            }
        }
    };

    // 密码预检：插件重启、手动刷新、或换了自定义密码之后，存的 PIN 可能已经作废。
    // 先问一句再跳，别把用户丢进密码页——那看起来像「我明明配置好了」。
    // 结果来自上面那次并发，这里不再发请求。
    let deadline_hit = precheck_started.elapsed() >= Duration::from_millis(CONNECT_DEADLINE_MS);
    if let Some(false) = pin_of(&chosen) {
        let other = fallback_line_for(&chosen);
        let other_label = line::LineId::parse(other).map_or_else(|| generated::i18n::t("另一条线", &[]), |l| l.label());
        match (view_entry(&server, other, &tailcat_base), pin_of(other)) {
            (Some(other_url), Some(true)) if !deadline_hit => {
                notify("open", generated::i18n::t("这条线的密码变了，改走{other_label}…", &[("other_label", &other_label)]));
                report_open_progress(&app, "pin", generated::i18n::t("这条线的密码变了，改走{other_label}…", &[("other_label", &other_label)]));
                chosen = other.to_string();
                url = other_url;
            }
            _ => {
                return Err(generated::i18n::t(
                    "「{name}」的访问密码变了。在电脑上打开 DSH Pocket 设置页，重新扫码更新这台电脑。",
                    &[("name", &server.name)],
                ));
            }
        }
    }
    notify("open", generated::i18n::t("正在打开（{line}）…", &[("line", &line_label(line::LineId::parse(&chosen)))]));
    report_open_progress(&app, "pin",
        generated::i18n::t("访问密码已通过（{line}）", &[("line", &line_label(line::LineId::parse(&chosen)))]),
    );
    // 横屏要把布局写死在 URL 里，否则首帧会按窄视口回落成手机版
    //（用户看到「电脑版变手机版」）。
    {
        // 每次导航都给地址加一个不同的一次性参数。
        //
        // 两台电脑共用同一个回环源，文档路径完全相同；地址不变，WebView 会
        // 继续用上一台留下的那份文档，里面引用的插件 `rev` 属于上一台。新那台
        // 不认识那个 rev，对插件请求回「200 + 空 body」，页面报
        // `HTML did not preload @deepseek-ai/dsh-client-modules/client.js`。
        // 换地址逼迫重新取文档，也顺带让代理的 304 路径不可能命中旧文档。
        // 这个参数只给 WebView 认，中继转发前会摘掉，不进上游。
        static NAV_BUST: AtomicU64 = AtomicU64::new(1);
        let bust = NAV_BUST.fetch_add(1, Ordering::Relaxed);
        let mut params: Vec<String> = Vec::new();
        params.push(format!("{NAV_BUST_PARAM}={bust}"));
        if desktop_layout {
            params.push("dsh-layout=desktop".to_string());
        }
        for p in params {
            url.push_str(if url.contains('?') { "&" } else { "?" });
            url.push_str(&p);
        }
    }
    // 换的是不是同一台电脑：决定要不要重新载入页面（见下面那段注释）。
    let same_machine = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        matches!(&st.active, Some((aid, _)) if aid == id)
    };
    // 先把新线路写进 status，再让 set_nav_target 按 gen 唤醒产物订阅：
    // 订阅线程醒来读 status 选 base（sessions_targets），晚写就会拿旧 base 重连，
    // 右栏仍挂在换线前那条长连接上。nav 事件的 lineRelay 也据此用新线路推导。
    {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        let mut ls = st.status.get(id).cloned().unwrap_or_default();
        ls.channel = chosen.clone();
        ls.reachable = true;
        // 界面读数 ms 只放纯链路耗时，和探测写回同一个口径；完整请求留在 *_ms 里，
        // 诊断面板单独显示。手动连接走的也是这条，否则连一次就把读数换成另一个量。
        match chosen.as_str() {
            "lan" => {
                ls.lan_ok = true;
                ls.ms = visible_ms(ls.lan_ms, ls.lan_conn_ms);
            }
            "tailcat" => {
                ls.tailcat_ok = true;
                ls.ms = visible_ms(ls.tailcat_ms, ls.tailcat_conn_ms);
            }
            _ => {
                ls.wan_ok = true;
                ls.ms = visible_ms(ls.wan_ms, ls.wan_conn_ms);
            }
        }
        st.status.insert(id.to_string(), ls);
    }
    // 唯一权威：一次写 NavTarget + active 缓存 + 中继端口，拿到全局单调 seq。
    // 以前这里只写 st.active，端口与待办 seq 各自在别处补，导航又紧随其后——
    // 跨线程推给 Kotlin 的中继目标常常晚于首个页面请求，表现为白屏 / 吃 503。
    // 导航身份交给 resolve_nav_identity：打开会话带本次点击的显式参数，
    // 其余入口仍靠 pending 待办与页面加载交接。
    let (nav_session, nav_workspace) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        resolve_nav_identity(explicit_identity, &st)
    };
    let nav_port = relay_port_for(id);
    let nav_seq = set_nav_target(
        &shared,
        id.to_string(),
        nav_session,
        nav_workspace,
        chosen.clone(),
        nav_port,
        url.clone(),
    );
    // 一次原子下发：把完整权威（含 seq）推给 Kotlin，它同步设中继目标后回执，
    // 导航才真正开始。这样页面首请求拿到的目标一定是这一次的，不是上一台的。
    {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        // 本回合记下的待办都绑到这次的 seq，旧回合的加载回合据此被 session_for_page_load 挡掉。
        for label in st.pending_sessions.keys().cloned().collect::<Vec<_>>() {
            st.pending_seq.insert(label, nav_seq);
        }
        if let Some(t) = &st.nav_target {
            // 权威 + 由它派生的中继目标同帧下发：Kotlin 收到后不需要再自己拼目标，
            // 只按 lineRelay 落地即可（和验证钩子 navState 读的是同一份派生）。
            let relay = crate::native_bridge::relay_target(&st.servers, &st.status, st.active.as_ref());
            // 视图状态走单一投影：导航身份 + settings 权威 viewMode + 由 url 推导的
            // pageKind。Kotlin 三栏订阅这同一份 shape，不再各自从 bootstrap / url 反推，
            // 避免「按钮是 native、内容被换成网页」的状态与内容分离。
            let vs = view_state::build_view_state(
                t.seq, &t.server_id, &t.session_id,
                &load_settings(app).view_mode, &t.url,
            );
            let mut nav = vs.to_json().as_object().unwrap().clone();
            nav.insert("workspace".into(), serde_json::json!(t.workspace));
            nav.insert("channel".into(), serde_json::json!(t.channel));
            nav.insert("relayPort".into(), serde_json::json!(t.relay_port));
            nav.insert("lineRelay".into(), relay);
            shell_api::shell_emit(crate::shell_config::event::KIND_NAV, &serde_json::Value::Object(nav));
        }
    }
    report_open_progress(&app, "switch", generated::i18n::t("切到「{name}」，正在换转发目标", &[("name", &server.name)]));
    emit_status_if_changed(&app, &shared);
    // 页面停在回环口时，「换线不重载」只对同一台电脑成立：换线只是把中继的转发目标
    // 换成这台电脑的另一条线路，后端还是同一个，SSE / WebSocket 自己重连，会话视图
    // 和草稿都留着。换电脑则是换了一整套后端——会话目录、工作区、鉴权 cookie 全不一样，
    // 页面里的客户端实例仍属于上一台电脑，点它的会话只会开出一条空会话或半截白页
    // （实测报 `conversation.input: sessions service unavailable`）。所以换电脑必须重载。
    let must_reload = !page_on_relay(app) || !same_machine;
    if must_reload {
        // 把目标地址一起写出来：中继端口没送到时会静默退回真实线路，页面照样打开，
        // 只是整页绕过中继（插件缓存不命中、换网要重载）。有这行一眼能看出开的是哪条地址。
        let where_to = host_port_of(&url).map(|(h, p)| format!("{h}:{p}")).unwrap_or_else(|| url.clone());
        let verb = if same_machine {
            generated::i18n::t("打开", &[])
        } else {
            generated::i18n::t("换电脑，重新载入", &[])
        };
        report_open_progress(&app, "navigate", generated::i18n::t("{verb}「{name}」的页面…（{where_to}）", &[("verb", &verb), ("name", &server.name), ("where_to", &where_to)]));
        open_view(app, &shared, id, &chosen, &url)?;
        if let Some(flag) = did_navigate { *flag = true; }
    } else {
        // 已经停在回环口：不导航，页面自己换数据源。这一步没有「加载页面」，
        // 直接收尾，进度层不留在屏幕上等一件不会发生的事。
        report_open_progress(&app, "done", generated::i18n::t("页面已在中继上，只换线路", &[]));
    }

    // 页面由 Rust 侧直接挂上（桌面端是独立 webview），前端不需要再跳转
    Ok(String::new())
}

/// 后台轮询：给所有电脑标线路状态；正在用公网时探测内网，通了自动切回。
///
/// 相对改前有四处收敛：
/// 1. **只在需要时探**：App 在后台（窗口不可见，前端 `visibilitychange` 会调
///    `set_polling_paused`）时整轮跳过；改前没有任何可见性判断，锁屏也照跑。
/// 2. **每台电脑按自己的节奏**：连续不通就指数退避到 320s（见 [`ProbeMemory`]），
///    改前不分好坏一律 10s，一条失效的公网线一天白打 8640 次。
/// 3. **多台电脑并发探**：改前 `for s in &servers` 串行，3 台双线机器最坏 18s，
///    比 10 秒间隔还长，看门狗线程永远追不上。
/// 4. **回切防抖**：判定统一走 [`switch::decide`]，候选稳定 20 秒、切完静默
///    60 秒才动手，避免一次抖动就整页 navigate。
fn spawn_watcher(app: AppHandle, shared: Shared) {
    std::thread::spawn(move || {
        // 每台电脑下一轮该在什么时候探（线程本地，不进 AppState，免得前端读到脏值）
        let mut next_due: HashMap<String, Instant> = HashMap::new();
        // 上一次见到的 net_rev：变了说明系统/界面报告过网络变更
        let mut last_net_rev: u64 = 0;
        // 网络变更后的快速复探：(下一次时刻, 剩余次数)。Wi-Fi 刚连上时 DHCP/DNS
        // 可能还没就绪，一次探不通不代表不通，隔几秒再补两次。
        let mut burst: Option<(Instant, u32)> = None;
        // 网络指纹基线：线程启动时先记一份，避免把「启动」当成「换网」
        let mut last_fp = net_fingerprint();
        // 上一次采指纹的时刻：采一次要建 UDP socket，按 NET_FP_INTERVAL 节流
        let mut last_fp_at = Instant::now();
        // 断线/重启恢复基线（线程本地，不进 AppState，免得前端读到脏值）：
        // `last_active_key` 是上一轮 active 的 (机器, 线路)，`last_online` 是那条线路当时是否在线。
        // 只在本轮确实探过 active 机器时更新；换机/换线时作废重建，避免误重载。
        let mut last_active_key: Option<(String, String)> = None;
        let mut last_online: Option<bool> = None;
        // wan_ok 首次变真的同步基线：每台机器一次，补冷启动单次同步错过的窗口。
        let mut synced_wan: std::collections::HashSet<String> = std::collections::HashSet::new();
        loop {
            // 1 秒一跳：既能让「暂停/恢复」快速生效，也便于按台错峰。
            std::thread::sleep(Duration::from_secs(1));

            // App 在后台就整轮跳过。先判它，才不会在后台白付「建 socket 采指纹」的成本：
            // 手机被切到后台时这一跳原本照样每秒建一次 UDP socket，一天约 8.6 万次，
            // 直接把 CPU 与射频钉在高功率态（发烫的主因之一）。
            // 回到前台时不用特殊处理：next_due 里的旧时间点早就在过去了，
            // 下一跳会立刻把所有电脑判成「到点」。
            let paused = shared.lock().unwrap_or_else(|e| e.into_inner()).polling_paused;
            if paused {
                continue;
            }

            // 系统级换网检测：出口源地址变了就当作「网换了」。不依赖任何原生回调，
            // 手机切 Wi-Fi/蜂窝、桌面换网卡都能发现。采一次要建 UDP socket，
            // 所以按 NET_FP_INTERVAL 节流——5 秒对切网仍然够快，也不再每秒唤醒一次射频。
            if net_fp_due(last_fp_at.elapsed()) {
                last_fp_at = Instant::now();
                let fp = net_fingerprint();
                if fp != last_fp {
                    last_fp = fp;
                    mark_network_changed(&mut shared.lock().unwrap_or_else(|e| e.into_inner()));
                }
            }

            let (servers, active, lan_capable, net_rev) = {
                let st = shared.lock().unwrap_or_else(|e| e.into_inner());
                (
                    st.servers.clone(),
                    st.active.clone(),
                    lan_capable_now(&st),
                    st.net_rev,
                )
            };
            // 网络变了：所有电脑立刻到点，并在 4 秒后补两次快速复探
            if net_rev != last_net_rev {
                last_net_rev = net_rev;
                next_due.clear();
                burst = Some((Instant::now() + Duration::from_secs(4), 2));
            }
            let now = Instant::now();
            if let Some((at, left)) = burst {
                if now >= at {
                    next_due.clear();
                    burst = if left > 1 {
                        Some((now + Duration::from_secs(4), left - 1))
                    } else {
                        None
                    };
                }
            }
            let due: Vec<Server> = servers
                .iter()
                .filter(|s| next_due.get(&s.id).map(|t| *t <= now).unwrap_or(true))
                .cloned()
                .collect();
            if due.is_empty() {
                continue;
            }

            // 网络 I/O 前给每台机器领序号：并发探测的完成顺序不等于发起顺序，
            // 写回时用序号仲裁，慢的旧探测不能覆盖新的。
            let probe_seqs: HashMap<String, u64> = {
                let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
                due.iter().map(|s| (s.id.clone(), reserve_probe_seq(&mut st))).collect()
            };
            // 多台电脑并发探，整体耗时 ≈ 最慢的那台（原来是相加）
            let tailcats: Vec<line::TailcatState> = shared.lock().unwrap_or_else(|e| e.into_inner()).tailcat_states.clone();
            let probed: Vec<(String, LineStatus)> = std::thread::scope(|scope| {
                let handles: Vec<_> = due
                    .iter()
                    .map(|s| {
                        let s = s.clone();
                        let tailcats = tailcats.clone();
                        scope.spawn(move || {
                            let st = LineStatus::probe_server(&s, lan_capable, &tailcats);
                            (s.id, st)
                        })
                    })
                    .collect();
                handles.into_iter().filter_map(|h| h.join().ok()).collect()
            });

            let next_status: HashMap<String, LineStatus>;
            {
                let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
                // 网络 I/O 乱序完成：序号落后于已写回结果的那批直接丢掉，
                // 既避免旧状态覆盖新状态，也避免旧结果污染退避计数。
                let probed: Vec<(String, LineStatus)> = probed
                    .iter()
                    .filter(|(id, _)| {
                        let seq = probe_seqs.get(id).copied().unwrap_or(0);
                        st.probe_seq.get(id).map(|&last| seq >= last).unwrap_or(true)
                    })
                    .cloned()
                    .collect();
                // 先把每台的内网结果收齐，整轮一次性 fold。
                // 逐台直接写全局 streak 会互相串味：A 失败 +1 后被 B 成功清零，
                // 或者反过来，结论跟着机器遍历顺序变。
                let mut lan_results: Vec<(bool, bool)> = Vec::with_capacity(probed.len());
                for (id, ls) in &probed {
                    // 连续失败计数：内网与公网各自看，用来算退避与 CAPABILITY 时长
                    let mem = st.probe_mem.entry(id.clone()).or_default();
                    if ls.reachable {
                        mem.ok = true;
                        mem.fail_streak = 0;
                    } else {
                        mem.ok = false;
                        mem.fail_streak = mem.fail_streak.saturating_add(1);
                    }
                    // 只有真的探过内网，失败才算数：判定「没 Wi-Fi」时 probe_server 直接
                    // 跳过内网探测、lan_ok 恒 false，把它记成失败会让 streak 一路涨到 5，
                    // capability_ttl 锁死在 300s —— 回家后最长 5 分钟内网仍显示不通。
                    let has_lan_url = servers
                        .iter()
                        .find(|s| &s.id == id)
                        .map(|s| !s.lan_url.trim().is_empty())
                        .unwrap_or(false);
                    lan_results.push((ls.lan_ok, lan_capable && has_lan_url));
                }
                st.lan_fail_streak = fold_lan_fail_streak(st.lan_fail_streak, &lan_results);
                // 连续三轮内网都不通，就承认「现在没 Wi-Fi」：进入 CAPABILITY_TTL 的
                // 省电逻辑（每 25–300s 才再试一次），不再每轮白付一次内网超时。
                // 万一判断错了也不怕：换网指纹一变就会把这个结论作废并立刻重探。
                if st.lan_capable && st.lan_fail_streak >= 3 {
                    st.lan_capable = false;
                    st.lan_capable_at = Some(Instant::now());
                }

                // 旧状态里没被本轮探到的机器原样保留（错峰轮询时它们还没到点）。
                // 探到的顺手记一格心跳，历史跟着状态一起留着。
                for (id, ls) in &probed {
                    let seq = probe_seqs.get(id).copied().unwrap_or(0);
                    store_probe(&mut st, id, ls.clone(), seq);
                }
                next_status = st.status.clone();
            }
            // 事件驱动：wan_ok 首次由假变真时补一次内网地址自愈。
            // 放在锁外执行——同步函数要发网络请求并回写地址簿，不能持 shared 锁。
            let wan_up = wan_first_up_after_probes(&probed, &mut synced_wan);
            if !wan_up.is_empty() {
                let snap: Vec<Server> = {
                    let st = shared.lock().unwrap_or_else(|e| e.into_inner());
                    st.servers.clone()
                };
                for id in wan_up {
                    if let Some(server) = snap.iter().find(|s| s.id == id) {
                        if let Some(status) = next_status.get(&id) {
                            startup_lan_sync_on_wan_up(&app, &shared, server, status);
                        }
                    }
                }
            }
            for (id, _) in &probed {
                let wait = shared
                    .lock()
                    .unwrap()
                    .probe_mem
                    .get(id)
                    .map(|m| m.interval_secs())
                    .unwrap_or(POLL_SECS);
                next_due.insert(id.clone(), Instant::now() + Duration::from_secs(wait));
            }

            // 断线/重启恢复检测（issue：关掉或重启 dsh web 后 pocket 静默死亡）：
            // 用「active 线路 offline→online 跃变」抓住 dsh web 重启后代理复活的瞬间，
            // 立刻用带 PIN 的 fresh 地址重导航，把停在 401 的页面救回来（无感重认证）。
            // 只在本轮确实探过 active 机器时更新基线，避免错峰轮询读到 stale 状态造成假跃变。
            let mut did_recover = false;
            let active_now = recovery_active_after_probes(&shared, &active);
            if let Some((id, channel)) = active_now.as_ref() {
                let ls = next_status.get(id);
                // 按重新读到的 active 那条线取通断。字面量比较会把 relay/tailcat 读成内网，
                // 于是「内网 false→true」被当成「当前线路恢复」而误重载页面。
                let online = match (ls, line::LineId::parse(channel)) {
                    (Some(s), Some(line)) => s.ok_for(line),
                    _ => false,
                };
                if let Some((rid, ch, url)) = recovery_after_probes(
                    &active_now, online, &next_status, &servers,
                    &mut last_active_key, &mut last_online,
                ) {
                    recover_active_view(&app, &rid, &ch, &url);
                    did_recover = true;
                }
            }

            // 回切判定：交给 switch::decide 统一算。
            //
            // 七条规则（断线立即降级、换网乐观切换、粘性优先、显著更优、稳住 20 秒、
            // 冷却、频率上限）都在那个纯函数里。这里只负责把这一轮的探测结果喂进去，
            // 并把「换到哪条 + 为什么」写进日志——排障时先看原因，再看数字。
            let mut switch_to: Option<String> = None;
            if !did_recover {
                if let Some((id, channel)) = &active {
                    let current = line::LineId::parse(channel);
                    let ls = next_status.get(id);
                    // 三条线这一轮的结果。ms 用纯链路：跟界面读数是同一个量，
                    // 否则「界面显示 200ms 却没换线」这种对不上的事还会再来。
                    let mut probes: Vec<switch::Probe> = Vec::new();
                    if let Some(s) = ls {
                        for (line, ok, ms) in [
                            (line::LineId::Lan, s.lan_ok, visible_ms(s.lan_ms, s.lan_conn_ms)),
                            (line::LineId::Relay, s.wan_ok, visible_ms(s.wan_ms, s.wan_conn_ms)),
                            (line::LineId::Tailcat, s.tailcat_ok, visible_ms(s.tailcat_ms, s.tailcat_conn_ms)),
                        ] {
                            probes.push(switch::Probe { line, ok, ms });
                        }
                    }
                    let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
                    // 没存密码的线路切过去只会换回一个 401 登录页，当成不可用。
                    // 当前线路不屏蔽：它已经带着 cookie 在工作。
                    let (lan_pin, wan_pin) = st
                        .servers
                        .iter()
                        .find(|s| &s.id == id)
                        .map(|s| (!s.lan_pin.trim().is_empty(), !s.wan_pin.trim().is_empty()))
                        .unwrap_or((false, false));
                    for probe in probes.iter_mut() {
                        if Some(probe.line) == current {
                            continue;
                        }
                        let has_pin = match probe.line {
                            line::LineId::Lan => lan_pin,
                            _ => wan_pin,
                        };
                        if !has_pin {
                            probe.ok = false;
                        }
                    }
                    let network_changed = consume_net_changed(&mut st);
                    let state = st.switch_state.entry(id.clone()).or_default();
                    if let Some((line, reason)) = switch::decide(state, now_ms(), current, &probes, network_changed) {
                        // 页面停在回环口时这次切换只是换转发目标，不重新导航；
                        // 停在旧 origin 时页面地址会变。排障时两者要知道是哪种。
                        let navigates = !page_on_relay(&app);
                        crate::native_log::log(format!(
                            "[switch] {id} {}→{} reason={} navigate={navigates}",
                            channel,
                            line.as_str(),
                            reason.as_str()
                        ));
                        switch_to = Some(line.as_str().to_string());
                    }
                }
            }

            if let Some(ch) = switch_to {
                if let Some((id, _)) = active.clone() {
                    // 回切本身就是一次导航，属于「用户会看见的变化」，此处不额外 emit，
                    // 由 connect_to 内部按需广播。
                    let _ = connect_to(&app, shared.clone(), &id, Some(ch), false, false, None, None);
                }
            }

            // 只有真的变了才广播（改前无条件全量推，一天 8640 次）
            emit_status_if_changed(&app, &shared);
        }
    });
}

#[tauri::command]
fn list_servers(state: tauri::State<Shared>) -> Vec<Server> {
    state.lock().unwrap_or_else(|e| e.into_inner()).servers.clone()
}

#[tauri::command]
fn save_server(app: AppHandle, state: tauri::State<Shared>, server: Server) -> Result<Vec<Server>, String> {
    // S2：业务真源在 shell.saveServer 分支，桌面不再直连 save_server_inner。
    // app/state 仍要收：Tauri 命令签名固定，且桥未安装时统一入口会回结构化 error。
    let _ = (&app, &state);
    let params = serde_json::to_string(&server).map_err(|e| generated::i18n::t("参数序列化失败：{e}", &[("e", &e.to_string())]))?;
    let reply = ShellReply::parse(&shell_api::shell_dispatch("shell.saveServer", &params));
    let values = reply.into_array()?;
    serde_json::from_value(serde_json::Value::Array(values)).map_err(|e| generated::i18n::t("服务器列表解析失败：{e}", &[("e", &e.to_string())]))
}

/// `save_server` 的实体，理由同 [`open_session_inner`]：原生设置页与 IPC 共用一条。
pub(crate) fn save_server_inner(
    app: &AppHandle,
    shared: &Shared,
    mut server: Server,
) -> Result<Vec<Server>, String> {
    if server.id.trim().is_empty() {
        server.id = new_id();
    }
    let servers = {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        match st.servers.iter_mut().find(|s| s.id == server.id) {
            Some(existing) => {
                // 载荷里没有 platform 时保住已学到的值，别把图标打回方框。
                keep_learned_platform(&mut server, existing);
                *existing = server.clone();
            }
            None => st.servers.push(server.clone()),
        }
        let servers = st.servers.clone();
        // 地址簿一改，订阅连接池要按新列表重连、聚合线程也立刻跑一轮。
        st.sessions_bus.bump_gen();
        st.artifacts_bus.bump_gen();
        st.credits_bus.bump_gen();
        servers
    };
    write_servers(app, &servers)?;
    Ok(servers)
}

#[tauri::command]
fn delete_server(app: AppHandle, state: tauri::State<Shared>, id: String) -> Result<Vec<Server>, String> {
    // S2：业务真源在 shell.deleteServer 分支，桌面不再直连 delete_server_inner。
    let _ = (&app, &state);
    let params = serde_json::json!({ "id": id }).to_string();
    let reply = ShellReply::parse(&shell_api::shell_dispatch("shell.deleteServer", &params));
    let values = reply.into_array()?;
    serde_json::from_value(serde_json::Value::Array(values)).map_err(|e| generated::i18n::t("服务器列表解析失败：{e}", &[("e", &e.to_string())]))
}

/// `delete_server` 的实体，理由同 [`open_session_inner`]。
pub(crate) fn delete_server_inner(
    app: &AppHandle,
    shared: &Shared,
    id: &str,
) -> Result<Vec<Server>, String> {
    let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
    st.servers.retain(|s| s.id != id);
    st.status.remove(id);
    if matches!(&st.active, Some((aid, _)) if aid == &id) {
        st.active = None;
    }
    // 删掉的电脑如果正占着一格分屏：把那格从分屏表里摘掉，剩下的重排，
    // 否则它会一直占着位置（页面还在，只是列表里已经没有它了）。
    let before = st.split.len();
    let drop_index = st.split.iter().position(|l| l.starts_with(&format!("pocket-{id}-")));
    #[cfg(desktop)]
    if let Some(i) = drop_index {
        // 按原有比例把剩下的格重新铺满，不把旧边界的绝对位置带歪。
        st.split_edges = drop_split_cell(&st.split_edges, i, before);
    }
    #[cfg(not(desktop))]
    let _ = drop_index;
    st.split.retain(|l| !l.starts_with(&format!("pocket-{id}-")));
    let split_changed = st.split.len() != before;
    let split_now = st.split.clone();
    // 分屏重排只在桌面端做；手机端没有多 webview 布局。
    #[cfg(mobile)]
    let _ = (split_changed, &split_now);
    let servers = st.servers.clone();
    // 地址簿一改，订阅连接池要按新列表重连、聚合线程也立刻跑一轮。
    st.sessions_bus.bump_gen();
    st.artifacts_bus.bump_gen();
    st.credits_bus.bump_gen();
    drop(st);
    write_servers(app, &servers)?;
    #[cfg(desktop)]
    if split_changed {
        let edges = shared.lock().unwrap_or_else(|e| e.into_inner()).split_edges.clone();
        if split_now.is_empty() {
            exit_split(app, shared);
        } else if let Err(e) = set_split_bounds(app, &split_now, &edges) {
            eprintln!("分屏重排失败：{e}");
        }
        shell_api::shell_emit(crate::shell_config::event::KIND_SPLIT, &serde_json::json!({ "labels": split_now }));
        shell_api::shell_emit(crate::shell_config::event::KIND_SPLITLAYOUT, &split_layout_payload(&split_now, &edges));
    }
    Ok(servers)
}

#[tauri::command]
fn status_all(state: tauri::State<Shared>) -> serde_json::Value {
    // S2：改回统一 status_payload 形状，逐台补旧前端的 statusMap[id] 兼容键。
    // 读裸状态只为兼容字段；统一字段全部来自 shell.status 的回包。
    let legacy: HashMap<String, LineStatus> = state
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .status
        .clone();
    let reply = ShellReply::parse(&shell_api::shell_dispatch("shell.status", "{}"));
    let Some(payload) = reply.into_object() else {
        // 桥未装好时仍把裸状态按兼容键给出去，抽屉不会因首帧空载荷白闪。
        return merge_status_compat(
            serde_json::Value::Object(serde_json::Map::new()),
            &legacy,
        );
    };
    merge_status_compat(payload, &legacy)
}


/// 读视图模式。本地页启动时从这里同步 localStorage——网页模式下 WebView 停在远程页，
/// 读不到本地页的存储，所以 Rust 这一份才是权威。
#[tauri::command]
fn get_view_mode(app: AppHandle) -> String {
    // S2：读写都走 shell.viewMode，归一逻辑只有一份。
    let reply = ShellReply::parse(&shell_api::shell_dispatch("shell.viewMode", "{}"));
    // 桥还没装好时回落到磁盘权威，不擅自报 web 把原生界面切错。
    reply
        .string_field("mode")
        .unwrap_or_else(|_| load_settings(&app).view_mode)
}

/// 写盘结果决定对外报什么。所有权威读取都走磁盘，所以写失败时只能报磁盘上的旧值，
/// 也不能广播新模式——否则三栏显示新状态，重启后却回到旧状态。
fn view_mode_write_outcome(
    write: &Result<(), String>,
    requested: &str,
    disk_current: &str,
) -> (String, bool) {
    match write {
        Ok(()) => (normalize_view_mode(requested), true),
        Err(_) => (normalize_view_mode(disk_current), false),
    }
}

/// 写视图模式的共用实现。command 与原生桥都走这里，归一逻辑只有一份。
/// 写盘失败如实返回 Err：不假报新模式，也不广播。
pub(crate) fn set_view_mode_inner(app: &AppHandle, mode: &str) -> Result<String, String> {
    let mut settings = load_settings(app);
    let disk_current = settings.view_mode.clone();
    settings.view_mode = normalize_view_mode(mode);
    let written = write_settings(app, &settings);
    let (effective, emit) = view_mode_write_outcome(&written, &settings.view_mode, &disk_current);
    if !emit {
        return Err(written.err().unwrap_or_else(|| generated::i18n::t("写视图模式失败", &[])));
    }
    // 模式是跨三栏（Kotlin 顶/底/右 + 本地页前端）的共享状态。写完权威立刻广播,
    // 订阅者据此刷新自己的视图，不再各自读过期快照/镜像。
    shell_api::shell_emit(crate::shell_config::event::KIND_VIEWMODE, &serde_json::json!({ "mode": effective }));
    Ok(effective)
}

/// 写视图模式。只接受 native / web，其余归一为 web。返回值是实际写入值。
#[tauri::command]
fn set_view_mode(app: AppHandle, mode: String) -> Result<String, String> {
    // S2：写盘与 pocket://view-mode 广播都由 shell.viewMode 分支完成。
    let _ = &app;
    let params = serde_json::json!({ "mode": mode }).to_string();
    let reply = ShellReply::parse(&shell_api::shell_dispatch("shell.viewMode", &params));
    reply.string_field("mode")
}

/// 读界面语言。磁盘 settings.json 是唯一权威；generated::i18n 是运行时镜像。
#[tauri::command]
fn get_language(app: AppHandle) -> String {
    load_settings(&app).language
}

/// 写语言的共用实现。command 与原生桥都走这里，归一逻辑只有一份。
/// 写盘失败如实返回 Err；只有落盘成功才切运行时语言并广播给壳。
pub(crate) fn set_language_inner(app: &AppHandle, lang: &str) -> Result<String, String> {
    let mut settings = load_settings(app);
    let effective = normalize_language(lang);
    settings.language = effective.clone();
    write_settings(app, &settings)?;
    generated::i18n::set_lang(&effective);
    shell_api::shell_emit("language", &serde_json::json!({ "language": effective }));
    Ok(effective)
}

/// 写界面语言。只接受 zh/en/ja/ko/ru，其余归一为 zh。返回值是实际写入值。
#[tauri::command]
fn set_language(app: AppHandle, lang: String) -> Result<String, String> {
    set_language_inner(&app, &lang)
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
    // 复用进程级 agent（见 probe_agent）：更新检查每 25 秒到 6 小时一次，
    // 每次重建 agent 都要重新握手 TLS，清单才几百字节，握手比正文还贵。
    // 注意超时与探测不同，所以单独一个 OnceLock，阈值取默认 8000ms。
    static FETCH_AGENT: std::sync::OnceLock<ureq::Agent> = std::sync::OnceLock::new();
    let agent = FETCH_AGENT.get_or_init(|| {
        ureq::AgentBuilder::new()
            .timeout(Duration::from_millis(8000))
            .build()
    });
    // 调用方传了自定义超时必须新建 agent（超时是构造参数，无法逐请求覆盖）
    let owned;
    let agent = match timeout_ms {
        Some(ms) if ms != 8000 => {
            owned = ureq::AgentBuilder::new()
                .timeout(Duration::from_millis(ms))
                .build();
            &owned
        }
        _ => agent,
    };
    let res = agent
        .get(&url)
        .set("user-agent", "DSH-Pocket-App")
        .call()
        .map_err(|e| generated::i18n::t("拉取失败：{e}", &[("e", &e.to_string())]))?;
    res.into_string().map_err(|e| generated::i18n::t("读取失败：{e}", &[("e", &e.to_string())]))
}

/// 系统打开链接的唯一实现：Android 上是 ACTION_VIEW（.apk 会先下载再拉起安装器）。
///
/// 命令体与 JNI 分发分支都必须调这里，不许互相调。这两条路曾经对接过：
/// `native_bridge` 的 OpenExternal 调 `open_external`，而命令体又转回
/// `shell_dispatch("shell.openExternal")`，环上没有出口。发布档 `panic = "abort"`，
/// 栈溢出直接杀进程，真机表现是点任何链接都闪退。
fn open_external_inner(app: &AppHandle, url: &str) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(url.to_string(), None::<&str>)
        .map_err(|e| generated::i18n::t("打不开链接：{e}", &[("e", &e.to_string())]))
}

/// 交给系统打开链接（前端 `invoke('open_external')` 入口）。
#[tauri::command]
fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    // S2：系统打开链接的方法名在 shell.openExternal，两端共用同一个入口；
    // 真实现是 open_external_inner，分发分支调它，不回调本命令。
    let _ = &app;
    let params = serde_json::json!({ "url": url }).to_string();
    let reply = ShellReply::parse(&shell_api::shell_dispatch("shell.openExternal", &params));
    match reply.error() {
        Some(error) => Err(error),
        None => Ok(()),
    }
}

/// 界面报告「网络环境变了」（`online` / `offline` / `navigator.connection change`）。
///
/// 一收到就清退避、清冷却、作废「没 Wi-Fi」缓存，轮询线程会在 1 秒内立刻重探一轮，
/// 4 秒后/8 秒后再补两次。改前这类事件只会更新 `lan_capable` 一个布尔值，
/// 真正的重连仍要等下一个轮询周期（最长 320 秒）。
#[tauri::command]
fn notify_network_changed(app: AppHandle, state: tauri::State<Shared>, reason: Option<String>) {
    {
        let mut st = state.lock().unwrap_or_else(|e| e.into_inner());
        mark_network_changed(&mut st);
        // lan/wan 可能变了：订阅连接池按新线路重连、聚合线程立刻跑一轮。
        st.sessions_bus.bump_gen();
        st.artifacts_bus.bump_gen();
        st.credits_bus.bump_gen();
    }
    // 立刻推一次状态：mark_network_changed 已经把每条线标成「切换中」，
    // 但探测要 1 秒后才跑、跑完才 emit。不在这里推的话，用户关掉 Wi-Fi 后
    // 界面还挂着上一张网的读数，看起来就是「半天没反应」。
    let shared = state.inner().clone();
    emit_status_if_changed(&app, &shared);
    if let Some(r) = reason {
        // 手机上没有可看的地方，留一行日志给用户反馈问题时抓
        eprintln!("[dsh-pocket] 网络环境变化：{r}");
    }
}

/// 界面把「当前网络能不能到局域网」告诉后端：手机连蜂窝时为 false，
/// 之后所有探测与连接都直接判内网不通，并给出「没连 Wi-Fi」的原因。
#[tauri::command]
fn set_lan_capable(app: AppHandle, state: tauri::State<Shared>, capable: bool) -> bool {
    // S2：真源在 shell.setLanCapable 分支，清退避 / 换线重连 / 立刻补探只写一份。
    let _ = (&app, &state);
    let params = serde_json::json!({ "capable": capable }).to_string();
    let reply = ShellReply::parse(&shell_api::shell_dispatch("shell.setLanCapable", &params));
    reply.bool_field("capable", capable)
}

/// 界面把「App 现在在不在前台」告诉后端。改前后台轮询完全没有可见性判断：
/// 用户锁屏、切到别的 App，看门狗照样每 10 秒发起一轮 HTTP 探测。
/// 现在窗口不可见就整轮跳过，回到前台立刻恢复。
#[tauri::command]
fn set_polling_paused(state: tauri::State<Shared>, paused: bool) {
    // S2：真源在 shell.setPollingPaused 分支，两端共用 apply_polling_paused。
    let _ = &state;
    let params = serde_json::json!({ "paused": paused }).to_string();
    let _ = ShellReply::parse(&shell_api::shell_dispatch("shell.setPollingPaused", &params));
}

/// 前后台切换的实体：Tauri 命令与原生桥共用这一份，别写两遍漂移。
/// 后台挂起要收掉所有 SSE 长连接；回到前台按新 gen 重连并立刻补一轮聚合。
pub(crate) fn apply_polling_paused(st: &mut AppState, paused: bool) {
    st.polling_paused = paused;
    if !paused {
        // 恢复时清掉退避计数：前台用户期待马上看到准确状态
        for mem in st.probe_mem.values_mut() {
            mem.fail_streak = 0;
        }
    }
    st.sessions_bus.bump_gen();
    st.artifacts_bus.bump_gen();
    st.credits_bus.bump_gen();
}

/// 立刻重探一台电脑的两条线路：新增/编辑后马上调，不必等 10 秒轮询，
/// 也不用让「打开」按钮替用户承担等待。
#[tauri::command]
fn probe_now(app: AppHandle, state: tauri::State<Shared>, id: String) -> Result<LineStatus, String> {
    let server = {
        let st = state.lock().unwrap_or_else(|e| e.into_inner());
        st.servers
            .iter()
            .find(|s| s.id == id)
            .cloned()
            .ok_or_else(|| generated::i18n::t("电脑不存在", &[]))?
    };
    // 与看门狗 / connect 保持一致：界面说没 Wi-Fi 也只信 capability_ttl 这么久，
    // 过期后仍要真探一次。改前这里读原始布尔，手动「重新探测」在省电期内会一直跳过内网。
    let lan_capable = lan_capable_now(&state.lock().unwrap_or_else(|e| e.into_inner()));
    // 网络 I/O 前领序号：写回时用序号仲裁，慢的旧探测不覆盖新结果。
    let probe_seq = {
        let mut st = state.lock().unwrap_or_else(|e| e.into_inner());
        reserve_probe_seq(&mut st)
    };
    let tailcats: Vec<line::TailcatState> = state.lock().unwrap_or_else(|e| e.into_inner()).tailcat_states.clone();
    let probed = LineStatus::probe_server(&server, lan_capable, &tailcats);
    let ls;
    {
        let mut st = state.lock().unwrap_or_else(|e| e.into_inner());
        ls = store_probe(&mut st, &id, probed, probe_seq);
        // 手动重探等于「用户想要最新结果」：把退避计数清零，
        // 免得某台刚恢复的机器还挂着 320s 的长间隔不回来。
        if let Some(mem) = st.probe_mem.get_mut(&id) {
            mem.fail_streak = 0;
        }
        if ls.lan_ok {
            st.lan_fail_streak = 0;
        }
    }
    // 与后台轮询共用「没变就不推」的逻辑
    let shared = state.inner().clone();
    emit_status_if_changed(&app, &shared);
    Ok(ls)
}

/// 后台把每台机器重新探一遍，写回状态再推给页面/原生壳。
///
/// 抽出来是给 JNI 用的：原生壳点「刷新」时不能同步探（探一台就要几百毫秒到几秒，
/// 原生那次调用会把 Kotlin 的线程占住，界面就成了「探测中」一直不动）。
/// 全自动配对：内网/公网探测通后，用本机 nodekey 向电脑注册白名单，换回 tc 地址
/// 写进地址簿。写回后 tailcat_url 非空，天然不再重复；失败留待下一轮重试
/// （助手可能还没就绪）。用一次性标记保证同一时刻只有一条 enroll 在飞。
static ENROLL_IN_FLIGHT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// enroll 诊断日志：探测循环每 10s 调一次，逐条记会刷屏。同一分钟只落一行汇总。
static LAST_ENROLL_LOG_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
fn enroll_log(msg: String) {
    use std::sync::atomic::Ordering;
    let now = now_ms();
    let last = LAST_ENROLL_LOG_MS.load(Ordering::Relaxed);
    if last == 0 || now.saturating_sub(last) >= 60_000 {
        LAST_ENROLL_LOG_MS.store(now, Ordering::Relaxed);
        crate::native_log::log(format!("[tailcat-enroll] {msg}"));
    }
}

fn enroll_tailcat(app: &AppHandle, shared: &Shared) {
    use std::sync::atomic::Ordering;
    if ENROLL_IN_FLIGHT
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Relaxed)
        .is_err()
    {
        return;
    }
    let (nodekey, servers, statuses) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        (st.tailcat_nodekey.clone(), st.servers.clone(), st.status.clone())
    };
    let targets: Vec<Server> = if nodekey.is_empty() {
        Vec::new()
    } else {
        servers
            .into_iter()
            .filter(|s| s.tailcat_url.trim().is_empty())
            .collect()
    };
    if nodekey.is_empty() {
        enroll_log("跳过：手机还没上报 nodekey（App 是否刷新过 bootstrap？）".to_string());
    }
    if targets.is_empty() {
        ENROLL_IN_FLIGHT.store(false, Ordering::Release);
        return;
    }
    let key_preview: String = nodekey.chars().take(20).collect();
    let app = app.clone();
    let shared = shared.clone();
    std::thread::spawn(move || {
        let mut notes: Vec<String> = Vec::new();
        notes.push(format!("nodekey={key_preview}… 待配={} 台", targets.len()));
        for server in targets {
            let status = statuses.get(&server.id);
            let Some((channel, base, pin)) = sessions_candidates(&server, status).into_iter().next() else {
                notes.push(format!("{}: 无可用线路(地址/密码未填)", server.name));
                continue;
            };
            // 走代理本地短路端点：它认 ?token=<PIN>（与会话/通知同一套鉴权），
            // 而 /dsh-pocket/* RPC 通道只认浏览器 cookie，纯 PIN 的 App 必然 401。
            let url = format!(
                "{}/__dsh-pocket/tailcat-enroll?token={}",
                base.trim_end_matches('/'),
                urlencode(pin.trim())
            );
            let body = serde_json::json!({
                "rpcId": format!("pocket-app-{}", now_ms()),
                "method": "tailcat.enroll",
                "payload": { "nodekey": nodekey },
            });
            let res = match app_tagged(build_probe_agent(ENROLL_HTTP_TIMEOUT_MS).post(&url))
                .set("content-type", "application/json")
                .send_string(&body.to_string())
            {
                Ok(r) => r,
                Err(e) => {
                    notes.push(format!(
                        "{}[{channel}]: POST失败 {}",
                        server.name,
                        why_failed(&e, ENROLL_HTTP_TIMEOUT_MS)
                    ));
                    continue;
                }
            };
            let code = res.status();
            if code >= 400 {
                notes.push(format!("{}[{channel}]: HTTP {code}", server.name));
                continue;
            }
            let text = match res.into_string() {
                Ok(t) => t,
                Err(e) => {
                    notes.push(format!("{}[{channel}]: 读回包失败 {e}", server.name));
                    continue;
                }
            };
            let value: serde_json::Value = match serde_json::from_str(&text) {
                Ok(v) => v,
                Err(_) => {
                    let preview: String = text.chars().take(200).collect();
                    notes.push(format!("{}[{channel}]: 回包非JSON {preview}", server.name));
                    continue;
                }
            };
            let addr = value
                .get("value")
                .and_then(|v| v.get("address"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if addr.is_empty() {
                let preview: String = text.chars().take(200).collect();
                notes.push(format!("{}[{channel}]: 回包无address(助手可能未就绪) {preview}", server.name));
                continue;
            }
            // 写回地址簿（唯一真源），再通知壳重拉，触发 ensureTailcatFromBootstrap 自动连。
            let mut updated = server.clone();
            updated.tailcat_url = addr.clone();
            if save_server_inner(&app, &shared, updated).is_ok() {
                shell_api::shell_emit(
                    crate::shell_config::event::KIND_TAILCATENROLLED,
                    &serde_json::json!({ "id": server.id, "address": addr }),
                );
                notes.push(format!("{}[{channel}]: 成功写入 {addr}", server.name));
            } else {
                notes.push(format!("{}[{channel}]: 拿到地址但写回失败", server.name));
            }
        }
        enroll_log(notes.join(" | "));
        ENROLL_IN_FLIGHT.store(false, Ordering::Release);
    });
}

// ---------- 启动时网络配置自愈 ----------
//
// 内网 IP 会随 DHCP / 换 Wi-Fi 变化，地址簿里的 lanUrl 就过时了。
// 中转通着的时候，App 能连到电脑插件，于是启动时问一次插件当前内网地址，
// 与地址簿比对后写回。中转不通时拿不到可信配置，什么都不做。

/// 插件只读端点路径。与插件 lib/network-config-endpoint.mjs 的 NETWORK_CONFIG_PATH 同值。
const NETWORK_CONFIG_PATH: &str = "/__dsh-pocket/network-config";
/// 启动同步的 HTTP 超时。走中转可能慢，但不能挡住启动，跑在后台线程。
const STARTUP_LAN_SYNC_TIMEOUT_MS: u64 = 8_000;

/// 只在中转可达、新地址非空且与旧地址不同时返回新地址。
/// 中转不通时返回 None：此时插件不可达，不能拿猜测改写地址簿。
fn startup_lan_sync_new_url(old: &str, fresh: &str, status: &LineStatus) -> Option<String> {
    if !status.wan_ok { return None; }
    let fresh = fresh.trim();
    if fresh.is_empty() || fresh == old.trim() { return None; }
    Some(fresh.to_string())
}

/// 事件驱动同步的跃变判定：本轮 wan_ok 首次为真、且基线未记过的机器才触发。
/// 冷启动单次同步会错过探活未就绪的窗口；这里在探活写回后补齐。
/// 基线只增不减：一次会话内每台机器只触发一次，避免反复同步。
fn wan_first_up_after_probes(
    probed: &[(String, LineStatus)],
    baseline: &mut std::collections::HashSet<String>,
) -> Vec<String> {
    let mut hit = Vec::new();
    for (id, ls) in probed {
        if !ls.wan_ok || baseline.contains(id) { continue; }
        baseline.insert(id.clone());
        hit.push(id.clone());
    }
    hit
}

/// 对一台机器做一次内网地址自愈：中转可达才问插件，回写成功记日志。
/// 供冷启动单次与 wan_ok 首次变真两处共用，判据与鉴权完全同源。
fn startup_lan_sync_on_wan_up(app: &AppHandle, shared: &Shared, server: &Server, status: &LineStatus) {
    if !status.wan_ok || server.wan_url.trim().is_empty() || server.wan_pin.trim().is_empty() { return; }
    let fresh = fetch_lan_url_via_relay(server, &server.wan_pin);
    let Some(new_url) = startup_lan_sync_new_url(&server.lan_url, &fresh, status) else { return; };
    let mut updated = server.clone();
    updated.lan_url = new_url.clone();
    if save_server_inner(app, shared, updated).is_ok() {
        crate::native_log::log(format!("[startup-lan-sync] {} 内网地址已更新为 {new_url}", server.name));
    }
}

/// 从中转线问一次插件当前内网地址。返回空串表示问不到或线路不通。
fn fetch_lan_url_via_relay(server: &Server, pin: &str) -> String {
    let base = server.wan_url.trim();
    if base.is_empty() || pin.trim().is_empty() { return String::new(); }
    let url = format!(
        "{}{}?token={}",
        base.trim_end_matches('/'), NETWORK_CONFIG_PATH, urlencode(pin.trim()));
    let res = match app_tagged(build_probe_agent(STARTUP_LAN_SYNC_TIMEOUT_MS).get(&url)).call() {
        Ok(r) => r,
        Err(ureq::Error::Status(_, r)) => r,
        Err(_) => return String::new(),
    };
    if res.status() >= 400 { return String::new(); }
    let text = match res.into_string() { Ok(t) => t, Err(_) => return String::new() };
    let value: serde_json::Value = match serde_json::from_str(&text) { Ok(v) => v, Err(_) => return String::new() };
    if value.get("ok").and_then(|v| v.as_bool()) != Some(true) { return String::new(); }
    value.get("value").and_then(|v| v.get("lanUrl")).and_then(|v| v.as_str()).unwrap_or("").to_string()
}

/// 启动后台同步：只看中转可达的电脑，回写变化的内网地址到地址簿。
/// 一次进程只跑一轮；对每台电脑只发一次请求，不跟后台探活抢锁。
fn spawn_startup_lan_config_sync(app: AppHandle, shared: Shared) {
    std::thread::spawn(move || {
        // 等第一轮探活落地再判定中转可达，否则 status 还是空快照。
        std::thread::sleep(Duration::from_millis(1200));
        let (servers, statuses): (Vec<Server>, HashMap<String, LineStatus>) = {
            let st = shared.lock().unwrap_or_else(|e| e.into_inner());
            (st.servers.clone(), st.status.clone())
        };
        for server in servers {
            let Some(status) = statuses.get(&server.id) else { continue };
            // 与 wan_ok 首次变真共用同一判据与写回，避免两处口径漂移。
            startup_lan_sync_on_wan_up(&app, &shared, &server, status);
        }
    });
}
pub(crate) fn probe_every_server(app: &AppHandle, shared: &Shared) {
    let servers = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        st.servers.clone()
    };
    let lan_capable = lan_capable_now(&shared.lock().unwrap_or_else(|e| e.into_inner()));
    // 网络 I/O 前给每台机器领序号：写回时用序号仲裁，慢的旧探测不覆盖新结果。
    let probe_seqs: HashMap<String, u64> = {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        servers.iter().map(|s| (s.id.clone(), reserve_probe_seq(&mut st))).collect()
    };
    let tailcats: Vec<line::TailcatState> = shared.lock().unwrap_or_else(|e| e.into_inner()).tailcat_states.clone();
    let probed: Vec<(String, LineStatus)> = std::thread::scope(|scope| {
        let handles: Vec<_> = servers
            .iter()
            .map(|s| {
                let s = s.clone();
                let tailcats = tailcats.clone();
                scope.spawn(move || {
                    let st = LineStatus::probe_server(&s, lan_capable, &tailcats);
                    (s.id, st)
                })
            })
            .collect();
        handles.into_iter().filter_map(|h| h.join().ok()).collect()
    });
    {
        let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
        for (id, ls) in probed {
            let seq = probe_seqs.get(&id).copied().unwrap_or(0);
            store_probe(&mut st, &id, ls, seq);
        }
    }
    emit_status_if_changed(app, shared);
    // 全自动配对：探测完若有本机 nodekey，尝试给还没 tc 地址的电脑注册白名单。
    // enroll_tailcat 内部自己判断条件、自己防重，不需要这里再判。
    enroll_tailcat(app, shared);
}

#[tauri::command]
fn connect(app: AppHandle, state: tauri::State<Shared>, id: String, channel: Option<String>, desktop_layout: Option<bool>) -> Result<String, String> {
    connect_to(&app, state.inner().clone(), &id, channel, desktop_layout.unwrap_or(false), true, None, None)
}

/// 一键分屏：地址簿里每台电脑各占一格，横向等分。
#[cfg(desktop)]
#[tauri::command]
fn split_all(app: AppHandle, state: tauri::State<Shared>) -> Result<Vec<String>, String> {
    enter_split(&app, state.inner())
}

/// 退出分屏，回到单屏（只留当前那台）。
#[cfg(desktop)]
#[tauri::command]
fn split_exit(app: AppHandle, state: tauri::State<Shared>) {
    exit_split(&app, state.inner());
}

/// 当前是否在分屏、分了哪几格（前端据此切换按钮文案）。
#[cfg(desktop)]
#[tauri::command]
fn split_state(state: tauri::State<Shared>) -> Vec<String> {
    state.lock().unwrap_or_else(|e| e.into_inner()).split.clone()
}

/// 前端首屏/重连时捞回完整布局：格数 + 归一化边界 + 常量，避免两套数字各写一份。
#[cfg(desktop)]
#[tauri::command]
fn split_layout(state: tauri::State<Shared>) -> serde_json::Value {
    let st = state.lock().unwrap_or_else(|e| e.into_inner());
    split_layout_payload(&st.split, &st.split_edges)
}

#[cfg(desktop)]
fn split_logical_width(app: &AppHandle) -> f64 {
    let window = app
        .get_window("main")
        .or_else(|| app.windows().values().next().cloned());
    let Some(window) = window else { return 1024.0 };
    let scale = window.scale_factor().unwrap_or(1.0);
    window
        .inner_size()
        .map(|s| s.to_logical::<f64>(scale).width)
        .unwrap_or(1024.0)
        .max(1.0)
}

/// 拖一条分割线：Rust 再钳一次最小格宽、写回状态、重排并广播，是布局的唯一真源。
#[cfg(desktop)]
#[tauri::command]
fn split_resize(
    app: AppHandle,
    state: tauri::State<Shared>,
    index: usize,
    fraction: f64,
) -> Result<serde_json::Value, String> {
    let (labels, mut edges) = {
        let st = state.lock().unwrap_or_else(|e| e.into_inner());
        (st.split.clone(), st.split_edges.clone())
    };
    if labels.is_empty() {
        return Err(generated::i18n::t("当前不在分屏", &[]));
    }
    edges = effective_split_edges(&edges, labels.len());
    if index >= edges.len() {
        return Ok(split_layout_payload(&labels, &edges));
    }
    let min_fraction = (SPLIT_MIN_CELL_PX / split_logical_width(&app)).min(0.45);
    edges[index] = clamp_edge(&edges, index, fraction, min_fraction);
    {
        let mut st = state.lock().unwrap_or_else(|e| e.into_inner());
        st.split_edges = edges.clone();
    }
    set_split_bounds(&app, &labels, &edges)?;
    let payload = split_layout_payload(&labels, &edges);
    shell_api::shell_emit(crate::shell_config::event::KIND_SPLITLAYOUT, &payload);
    Ok(payload)
}

/// 移动端没有多 webview，分屏是空实现，仅为了让前端一套调用逻辑两端都能跑。
#[cfg(mobile)]
#[tauri::command]
fn split_all(_app: AppHandle, _state: tauri::State<Shared>) -> Result<Vec<String>, String> {
    Err(generated::i18n::t("手机上没有分屏", &[]))
}

#[cfg(mobile)]
#[tauri::command]
fn split_exit(_app: AppHandle, _state: tauri::State<Shared>) {}

#[cfg(mobile)]
#[tauri::command]
fn split_state(_state: tauri::State<Shared>) -> Vec<String> {
    Vec::new()
}

#[cfg(mobile)]
#[tauri::command]
fn split_layout(_state: tauri::State<Shared>) -> serde_json::Value {
    serde_json::json!({ "labels": Vec::<String>::new(), "edges": Vec::<f64>::new(), "gap": 0, "minCell": 0 })
}

#[cfg(mobile)]
#[tauri::command]
fn split_resize(
    _app: AppHandle,
    _state: tauri::State<Shared>,
    _index: usize,
    _fraction: f64,
) -> Result<serde_json::Value, String> {
    Err(generated::i18n::t("手机上没有分屏", &[]))
}

/// 本地壳报告会话区矩形。桌面端竖条/抽屉/底栏留在本地页，
/// 远程网页只占这块矩形；子 WebView 的定位统一读这里。
#[tauri::command]
fn report_stage_bounds(app: AppHandle, state: tauri::State<'_, Shared>, x: f64, y: f64, width: f64, height: f64) {
    if width <= 0.0 || height <= 0.0 { return; }
    let mut st = state.lock().unwrap_or_else(|e| e.into_inner());
    st.stage_bounds = Some((x, y, width, height));
    drop(st);
    // 抽屉开合会改变内容区宽度：上报新矩形后立刻重定位当前单屏的远程 webview。
    // 只存值不重排的话，内容区 webview 仍是旧宽度，右侧留白或盖住抽屉。
    // stage_rect / LogicalPosition / Webview::set_position 只存在于桌面端；手机只存矩形。
    #[cfg(desktop)]
    {
        let layout = {
            let st = state.lock().unwrap_or_else(|e| e.into_inner());
            (!st.split.is_empty(), !st.overview.is_empty())
        };
        if layout.0 || layout.1 { return; } // 分屏/全览格由各自的布局负责
        let app2 = app.clone();
        let shared2 = state.inner().clone();
        std::thread::spawn(move || {
            for (label, view) in app2.webviews() {
                if !label.starts_with("pocket-") || is_overview_label(&label) { continue; }
                let (sx, sy, sw, sh) = stage_rect(&app2, &shared2);
                let _ = view.set_position(LogicalPosition::new(sx, sy));
                let _ = view.set_size(LogicalSize::new(sw, sh));
            }
        });
    }
    #[cfg(mobile)]
    let _ = &app;
}

/// 本地壳报告当前视图与弹窗状态。设置页 / 主题色弹窗都画在本地页，
/// 原生子 WebView 盖在 DOM 之上，所以必须在这里统一隐藏；返回会话再恢复。
#[tauri::command]
fn set_shell_context(app: AppHandle, state: tauri::State<'_, Shared>, view: String, modal: bool) {
    #[cfg(desktop)]
    {
        let shared = state.inner().clone();
        let next_view = if view == "settings" || view == "chat" {
            view.clone()
        } else {
            "session".to_string()
        };
        let view_changed = {
            let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
            let changed = st.shell_view != next_view;
            st.shell_view = next_view;
            st.shell_modal = modal;
            changed
        };
        if shell_context_blocks(&shared) {
            // 视图切换先退回单屏，和远程 dshpocket://settings 的既有行为一致；
            // 临时弹窗只隐藏，不动分屏 / 全览布局。
            if view_changed {
                exit_split(&app, &shared);
            }
            hide_views(&app);
        } else {
            restore_shell_views(&app, &shared);
        }
    }
    #[cfg(mobile)]
    let _ = (&app, &state, view, modal);
}

/// 本地壳报告抽屉开合。Rust 自己按「竖条 + 抽屉 + 底栏」算会话区矩形，
/// 不依赖前端上报的坐标（真机上坐标上报有时不触发），开合后立刻重排 webview。
#[tauri::command]
fn set_drawer_open(app: AppHandle, state: tauri::State<'_, Shared>, open: bool) {
    {
        let mut st = state.lock().unwrap_or_else(|e| e.into_inner());
        st.drawer_open = open;
    }
    #[cfg(desktop)]
    {
    let layout = {
        let st = state.lock().unwrap_or_else(|e| e.into_inner());
        (!st.split.is_empty(), !st.overview.is_empty())
    };
    if layout.0 || layout.1 { return; }
    let app2 = app.clone();
    let shared2 = state.inner().clone();
    std::thread::spawn(move || {
        for (label, view) in app2.webviews() {
            if !label.starts_with("pocket-") || is_overview_label(&label) { continue; }
            let (sx, sy, sw, sh) = stage_rect(&app2, &shared2);
            let _ = view.set_position(LogicalPosition::new(sx, sy));
            let _ = view.set_size(LogicalSize::new(sw, sh));
        }
    });
    }
    #[cfg(mobile)]
    let _ = app;
}

/// 桌面本地壳的固定尺寸（与 app/src/style.css 的竖条 70px / 底栏 64px 同口径）。
#[cfg(desktop)]
const DESKTOP_RAIL_W: f64 = 70.0;
#[cfg(desktop)]
const DESKTOP_FOOT_H: f64 = 44.0;

/// 会话区矩形。桌面本地壳固定：左侧竖条 70px + 工作区抽屉 300px，底部会话栏 64px。
/// 远程 WebView 只占剩下的内容区，不覆盖本地壳。
/// 抽屉开合由 JS `report_stage_bounds` 更新；没上报时用「抽屉展开」的初始态。
/// 桌面本地壳的底栏胶囊 / 浮窗数据：与安卓 shell.live 走同一个抓取函数，
/// 读当前会话所在电脑的 /__dsh-pocket/live。读不到回 null，不画零。
#[tauri::command]
fn live_counts(state: tauri::State<'_, Shared>, session_id: String) -> Option<serde_json::Value> {
    // S2：底栏胶囊与安卓 shell.live 共用 fetch_live_counts，读不到回 None 不画零。
    let _ = &state;
    let params = serde_json::json!({ "sessionId": session_id }).to_string();
    let reply = ShellReply::parse(&shell_api::shell_dispatch("shell.live", &params));
    reply.into_object()
}

/// 桌面本地底栏的左右键：DSH 侧栏 DOM 在远程 webview 里，本地页够不着。
/// 通过当前活跃机器（或当前分屏/全览格）的 webview eval 远程钩子来点官方按钮。
/// side: left=左侧栏，right=右侧栏。
#[tauri::command]
fn toggle_remote_sidebar(app: AppHandle, state: tauri::State<'_, Shared>, side: String) -> Result<bool, String> {
    let label = {
        let st = state.lock().unwrap_or_else(|e| e.into_inner());
        match &st.active {
            Some((id, ch)) => view_label(id, ch),
            None => return Ok(false),
        }
    };
    let Some(view) = app.get_webview(&label) else { return Ok(false); };
    let hook = if side == "right" { "window.__pocketToggleRightbar" } else { "window.__pocketToggleSidebar" };
    let js = format!(
        "(function(){{try{{var f={hook};return typeof f==='function'?!!f():false;}}catch(e){{return false;}}}})()",
    );
    view.eval(&js).map_err(|e| generated::i18n::t("远程侧栏切换失败：{e}", &[("e", &e.to_string())]))?;
    Ok(true)
}

#[cfg(desktop)]
fn stage_rect(app: &AppHandle, shared: &Shared) -> (f64, f64, f64, f64) {
    let (drawer_open, from_state) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        (st.drawer_open, st.stage_bounds)
    };
    let window = app.get_window("main").or_else(|| app.windows().values().next().cloned());
    let scale = window.as_ref().and_then(|w| w.scale_factor().ok()).unwrap_or(1.0);
    let size = window.and_then(|w| w.inner_size().ok()).map(|s| s.to_logical::<f64>(scale))
        .unwrap_or(LogicalSize::new(1024.0, 768.0));
    // 内容区宽度由抽屉开合决定：展开让出抽屉 300px，收起只留竖条 70px。
    // 不用 JS 上报的 getBoundingClientRect —— 它在 transform 动画中取到中间值，
    // 且真机上 IPC 上报时机不可靠。Rust 自己按本地壳的固定尺寸算，稳定。
    let left = if drawer_open { DESKTOP_RAIL_W + 300.0 } else { DESKTOP_RAIL_W };
    let _ = from_state; // 保留字段兼容旧前端，定位不再依赖它
    let w = (size.width - left).max(320.0);
    let h = (size.height - DESKTOP_FOOT_H).max(240.0);
    (left, 0.0, w, h)
}

/// 首屏画好之后再把主窗口亮出来。
/// tauri.conf.json 里 `visible: false`：改前窗口一出现就是白底，等 JS 跑完、
/// 列表渲染出来才变成纸色，肉眼能看见一次白闪。现在等前端调这个命令再 show，
/// 配合 `backgroundColor` 做到「出现即成品」。
#[tauri::command]
fn show_main(app: AppHandle) {
    if let Some(w) = app.get_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// 打开远程页面后注入顶部横条：机器名 + 当前线路延迟，点右侧「切换」下拉出所有电脑。
/// 远程源拿不到 Tauri IPC，所以只用 <a href> 导航，展开/收起用原生 <details>，不依赖脚本。
/// 顶栏首字母块：取名称第一个字符（英文转大写）。空名称给问号，
/// 否则会渲染出一个空的色块，看起来像头像没加载出来。
fn initial_of(name: &str) -> String {
    name.trim()
        .chars()
        .next()
        .map(|c| c.to_uppercase().to_string())
        .unwrap_or_else(|| "?".into())
}

/// 顶栏里的一行线路：`内网 16 ms` 或 `内网 —`。
/// 两条线各占一行，用户一眼能看出「现在走哪条、另一条通不通」，不用点开抽屉。
/// 顶栏那一行：当前线路名 + 延迟。
///
/// 只写一条线——两条线各写一行时，用户得自己判断「现在到底走哪条」，
/// 而切网期间两行都是上一张网的旧读数。切网中写「切换中」，不写数字。
fn meta_line(channel: &str, st: Option<&LineStatus>) -> String {
    let line = line::LineId::parse(channel);
    let label = line_label(line);
    let switching = st.map(|s| s.switching).unwrap_or(false);
    let ms = match (st, line) {
        (Some(s), Some(l)) if s.ok_for(l) && s.ms_for(l) > 0 => s.ms_for(l),
        _ => 0,
    };
    let known = ms > 0 && !switching;
    // 数值与单位之间不留空格：顶栏一行窄，`16ms` 才不挤。
    let text = if switching {
        generated::i18n::t("切换中", &[])
    } else if known {
        format!("{ms}ms")
    } else {
        "—".to_string()
    };
    let tone = if switching {
        "switching"
    } else if known {
        line.map_or("off", |l| match l {
            line::LineId::Lan => "lan",
            line::LineId::Relay => "relay",
            line::LineId::Tailcat => "tailcat",
        })
    } else {
        "off"
    };
    format!(
        "<span class=\"line {tone}\"><span class=\"k\">{label}</span><span class=\"v\">{text}</span></span>",
        tone = tone,
        label = label,
        text = text,
    )
}

fn control_bar(
    servers: &[Server],
    active_id: &str,
    channel: &str,
    status: &HashMap<String, LineStatus>,
    origin: &str,
    // 所有电脑的会话快照：远程页的抽屉要按「电脑 → 工作区 → 会话」分组，
    // 只有壳有全局视角，所以由注入带进去（注入那一刻的内容）。
    snapshot: &serde_json::Value,
    // 最近一次取到的更新清单：远程页点版本号时用它就地判断，不再发请求。
    update: &serde_json::Value,
    // App 自己的版本号：远程页抽屉底部要显示它，并作为「检查更新」的入口。
    version: &str,
    // 会话全览格自身的 label（普通页面为空）：决定要不要挂「关闭分区」键及其 href。
    cell_label: &str,
    // 分屏 / 全览格的 label（单屏为空）：退出键靠它告诉 Rust 是从哪一格点的。
    grid_label: &str,
) -> String {
    // 配色跟管理页同一套：奶油纸底 / 暖炭底由 prefers-color-scheme 切换，
    // 这里只引用变量，别在行内写死颜色（否则亮色 DSH 页面上会压一条黑带）。
    const BG: &str = "var(--bar-bg)";
    const FG: &str = "var(--bar-ink)";
    const DIM: &str = "var(--bar-dim)";
    const LINE: &str = "var(--bar-line)";
    const ACCENT: &str = "var(--bar-lan)"; // 内网
    const WARM: &str = "var(--bar-wan)"; // 公网

    // 换机器只在工作区抽屉里做（底栏不再有机器胶囊）：一行一台电脑。
    // href 必须由 Rust 决定——远程页自己不知道别的机器地址：
    //   桌面端 → dshpocket://switch?id=…，由子 webview 的 on_navigation 拦下、只切视图不重载；
    //   手机端 → 那台机器的入口地址，点一下整页导航过去（只有一个 WebView）。
    // 当前这台带 data-cur，点了只收起抽屉，不重新加载。
    // 抽屉里每台电脑一行：名字 + 两条线路的延迟 + 「这一行点了去哪儿」。
    // 这些必须是 JSON 而不是 HTML——远程页的抽屉要按「电脑 → 工作区 → 会话」分组渲染，
    // 分组需要机器名/延迟/可点地址，拼好的 HTML 再也拆不开。
    let mut links: Vec<serde_json::Value> = Vec::new();
    for s in servers {
        let st = status.get(&s.id).cloned();
        let current = s.id == active_id;
        // 当前这台按真实通道；其余取「能用的里最好的」：内网优先
        let used = if current {
            // 当前这台按 active 记的真实线路名（lan/relay/tailcat），不再二分。
            line::LineId::parse(channel).map_or("lan", |l| l.as_str())
        } else if let Some(best) = st
            .as_ref()
            .and_then(|x| line::LineId::PREFERENCE.iter().copied().find(|l| x.ok_for(*l)))
        {
            // 其余机器取「探测说通」里最优的一条；以前只认内网与中转，
            // Tailcat 通着也会显示成离线。
            best.as_str()
        } else {
            ""
        };
        // 手机端只给「探测说通」的那条线路的地址。
        //
        // 以前离线时也猜一条线（内网优先）让用户点，结果是跳到打不通的地址；
        // 更糟的是那个内网 IP 可能已被别的设备占用——对方用同一套代理，于是
        // 拿着这台机器的 PIN 去敲别人家的门，浏览器里就是「密码错误 / 尝试次数过多」，
        // 还会把人家的限速计数打上去。宁可这一行点不动并写明原因。
        // 手机端：把「去哪台、看哪条」交回本地页，由壳 connect（验 PIN、必要时换线）
        // 之后再打开会话。直接给别的机器的入口地址是错的——远程页 navigation 带不了
        // 我们那套线路判断，一条过期线路的 PIN 敲下去就是「要输密码」，而且跳到密码页
        // 之后再也回不来（那里没有抽屉）。
        let href = if cfg!(desktop) {
            Some(format!("dshpocket://switch?id={}", urlencode(&s.id)))
        } else {
            Some(format!(
                "{APP_PAGE}?pocket_view=session&pocket_server={}",
                urlencode(&s.id)
            ))
        };
        links.push(serde_json::json!({
            "id": s.id,
            "name": s.name,
            "href": href.unwrap_or_default(),
            "cur": current,
            "online": !used.is_empty(),
            "lanMs": st.as_ref().map(|x| if x.lan_ok { x.lan_ms } else { 0 }).unwrap_or(0),
            "wanMs": st.as_ref().map(|x| if x.wan_ok { x.wan_ms } else { 0 }).unwrap_or(0),
            // 平台：地址簿里手选的那份优先（离线也能画对图标），其次插件上报的
            // process.platform；都没有才退通用显示器，不猜。
            "platform": if s.platform.trim().is_empty() {
                snapshot
                .get("servers")
                .and_then(|v| v.as_array())
                .and_then(|list| {
                    list.iter().find(|e| {
                        e.get("id").and_then(|v| v.as_str()) == Some(s.id.as_str())
                    })
                })
                .and_then(|e| e.get("platform"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
            } else {
                s.platform.trim()
            }
                .to_string(),
        }));
    }

    // 底栏只剩工具键，左边抽屉 + 侧栏，右边右侧栏（横竖屏按钮由 ORIENT_JS 插在它右边）。
    // 机器列表与设置都搬进抽屉：底栏上再放一份，用户就要在两处猜哪份才是真的。
    // 侧栏键是「左栏面板」图标（矩形 + 左侧竖线），抽屉键是三条等长横线，两枚不会认混。
    let menu = "<svg width=\"15\" height=\"15\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" \
stroke-width=\"1.7\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" \
rx=\"2\"/><path d=\"M9 4v16\"/></svg>";

    // 右侧栏快捷开关：手机上没有好地方点 DSH 自己的右栏按钮，这里补一个
    let panel = "<svg width=\"15\" height=\"15\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" \
stroke-width=\"1.7\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" \
rx=\"2\"/><path d=\"M15 4v16\"/></svg>";

    // 工作区抽屉键：三条等长横线（标准 menu 图标）
    let drawer_icon = "<svg width=\"15\" height=\"15\" viewBox=\"0 0 24 24\" fill=\"none\" \
stroke=\"currentColor\" stroke-width=\"1.7\" stroke-linecap=\"round\" stroke-linejoin=\"round\">\
<path d=\"M4 6h16M4 12h16M4 18h16\"/></svg>";

    // 底栏中间：当前会话的「任务 x/y · 子代理 x/y」。数字由插件算（见 lib/live.mjs），
    // 壳这里只是一块占位与两个 span；内容与显隐全由注入脚本翻，壳不猜业务。
    let live = "<div class=\"pbc\" id=\"__pocket_live\" hidden>\
<span class=\"pbc-i\" id=\"__pocket_live_todo\" hidden></span>\
<span class=\"pbc-i\" id=\"__pocket_live_agent\" hidden></span></div>";

    // 全览格底栏的「关闭分区」：图片按钮（内联 SVG），点它走 dshpocket://close-cell，
    // 由子 webview 的 on_navigation 拦下交给 close_overview_cell；进行中时钩子把它禁用。
    let close_label = generated::i18n::t("关闭分区", &[]);
    let close_btn = format!(
        "<a class=\"gear cell-close\" id=\"__pocket_cell_close\" href=\"{}\" title=\"{close_label}\" aria-label=\"{close_label}\" aria-disabled=\"true\">\
<svg width=\"15\" height=\"15\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" \
stroke-width=\"1.7\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M6 6l12 12M18 6L6 18\"/></svg></a>",
        format!("dshpocket://close-cell?label={}", esc_attr(cell_label)),
    );

    // 布局退出键：只在分屏 / 全览格的底栏出现（CSS 按 data-pocket-* 切）。
    // href 带格子 label；会话 id 由注入脚本在点击那一刻补上，不能在这里烘死。
    let grid_label_text = generated::i18n::t("退出分屏", &[]);
    let grid_btn = format!(
        "<a class=\"gear grid-exit\" id=\"__pocket_grid_exit\" data-grid-label=\"{}\" \
href=\"dshpocket://exit-grid?label={}\" title=\"{grid_label_text}\" aria-label=\"{grid_label_text}\">\
<svg width=\"15\" height=\"15\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" \
stroke-width=\"1.7\" stroke-linecap=\"round\" stroke-linejoin=\"round\">\
<path d=\"M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5\"/></svg></a>",
        esc_attr(grid_label),
        esc_attr(grid_label),
    );

    let workspace_label = generated::i18n::t("工作区", &[]);
    let sidebar_label = generated::i18n::t("侧边栏", &[]);
    let rightbar_label = generated::i18n::t("右侧栏", &[]);
    let html = format!(
        "<div class=\"pbl\">\
<button class=\"gear\" id=\"__pocket_drawer_btn\" type=\"button\" title=\"{workspace_label}\" aria-label=\"{workspace_label}\">{drawer}</button>\
<button class=\"gear\" id=\"__pocket_menu\" type=\"button\" title=\"{sidebar_label}\" aria-label=\"{sidebar_label}\">{menu}</button></div>\
{live}\
<div class=\"pbr\">\
{grid}{close}\
<button class=\"gear\" id=\"__pocket_right\" type=\"button\" title=\"{rightbar_label}\" aria-label=\"{rightbar_label}\">{panel}</button></div>",
        drawer = drawer_icon,
        menu = menu,
        panel = panel,
        live = live,
        grid = grid_btn,
        close = close_btn,
    );

    let html_lit = serde_json::to_string(&html).unwrap_or_else(|_| "''".into());

    // 顶部标题行：机器首字母 + 名称 + 两条线路的延迟。远程页没有 App 的一级标题，
    // 用户要知道「现在看的是哪台电脑、内网和公网各多少」。不透明吸顶，避免内容透上来。
    let cur = servers.iter().find(|s| s.id == active_id);
    let st = status.get(active_id);
    // 顶栏与抽屉同一套规则：只写当前这条线（内网/中转/Tailcat），切网中写「切换中」。
    let current_line = meta_line(channel, st);
    // 标题位由脚本填当前会话标题（document.title 去掉产品名），拿不到才退回机器名。
    // 标题左边放这台电脑的平台图标（mac 苹果 / win 四格）：首字母方块对多台机器
    // 没有辨识度，而「现在看的是哪台」正是这行要回答的。平台取自会话快照。
    let cur_platform = match cur.map(|s| s.platform.trim()).filter(|p| !p.is_empty()) {
        Some(p) => platform_icon(p),
        None => snapshot
            .get("servers")
            .and_then(|v| v.as_array())
            .and_then(|list| {
                list.iter().find(|e| {
                    e.get("id").and_then(|v| v.as_str()) == Some(active_id)
                })
            })
            .and_then(|e| e.get("platform"))
            .and_then(|v| v.as_str())
            .map(platform_icon)
            .unwrap_or("unknown"),
    };
    let top = format!(
        "<span class=\"av {platform}\" title=\"{name}\" aria-label=\"{name}\"></span>\
<span class=\"nm\" data-pd-title data-pd-fallback=\"{name}\">{name}</span>\
<span class=\"meta\">{line}</span>",
        platform = cur_platform,
        name = esc_html(cur.map(|s| s.name.as_str()).unwrap_or("")),
        line = current_line,
    );
    let top_lit = serde_json::to_string(&top).unwrap_or_else(|_| "\"\"".into());
    // 注入是幂等的（`#__pocket_bar` 已存在就 return），而切机器时主 webview 通常
    // 复用同一个文档：顶栏图标是首次注入时写死的 class，不跟着重算就一直停在
    // 上一台电脑上（标题有 MutationObserver 兜着会自己变，图标没有，于是看起来
    // 像「名字换了图标没换」）。这两个字面量就是给重入时对齐用的。
    let platform_lit = serde_json::to_string(cur_platform).unwrap_or_else(|_| "\"unknown\"".into());
    let name_lit = serde_json::to_string(cur.map(|s| s.name.as_str()).unwrap_or(""))
        .unwrap_or_else(|_| "\"\"".into());
    // 顶栏让位规则只对桌面壳形态生效：桌面注入 #__pocket_top 标题行，需要 DSH 网页
    // 把自带顶栏压零；安卓原生壳不注入那条标题行，网页顶栏必须完整显示并自适应宽度，
    // 所以壳形态为安卓时跳过 REMOTE_HEADER_YIELD_CSS。
    // 共享抽屉 CSS 是渲染真源，远程页必须拿到同一份；保留顶栏/底栏与右侧栏的旧样式，
    // 共享样式后追加，确保抽屉自己的变量与类名不被旧规则压掉。
    // NATIVE_SHELL_CSS 在移动端隐藏注入的 DOM 根节点，与让位规则无关，始终拼接。
    let header_yield_css = if shell_api::shell_form_injects_desktop_facade(shell_api::shell_form()) {
        REMOTE_HEADER_YIELD_CSS
    } else {
        ""
    };
    let css_lit = serde_json::to_string(&format!(
        "{BAR_CSS}\n{REMOTE_FACADE_CSS}\n{header_yield_css}{SHARED_DRAWER_CSS}{NATIVE_SHELL_CSS}"
    ))
    .unwrap_or_else(|_| "\"\"".into());
    // 远程页没有 ESM 加载器：把共享抽屉 JS 的 export 行去掉后当普通脚本内联。
    // 求值后 window.DshDrawer 指向同一套 API，REMOTE_FACADE_JS 用它 mount 远程 adapter。
    let drawer_js = strip_drawer_exports(SHARED_DRAWER_JS);
    let active = servers.iter().find(|s| s.id == active_id);
    let pin = active
        .map(|s| match line::LineId::parse(channel) {
            Some(line::LineId::Lan) => s.lan_pin.clone(),
            _ => s.wan_pin.clone(),
        })
        .unwrap_or_default();
    let pin_lit = serde_json::to_string(&pin).unwrap_or_else(|_| "\"\"".into());

    // 抽屉里的电脑列表与底部那颗设置键也是 Rust 侧生成的：远程页不知道别的机器地址，
    // 也拿不到 App 的页面地址，这两件事只有壳知道。
    let links_lit = serde_json::to_string(&links).unwrap_or_else(|_| "[]".into());
    // 会话快照：壳每 10 秒拉一次所有电脑，注进来的是「这一刻」的内容。
    let sessions_lit = serde_json::to_string(snapshot)
        .unwrap_or_else(|_| "{\"at\":0,\"servers\":[]}".into());
    let update_lit = serde_json::to_string(update).unwrap_or_else(|_| "null".into());
    let translation_table: std::collections::BTreeMap<&str, String> = REMOTE_I18N_KEYS
        .iter()
        .map(|key| (*key, generated::i18n::t(key, &[])))
        .collect();
    let i18n_lit = serde_json::to_string(&translation_table).unwrap_or_else(|_| "{}".into());
    let facade = REMOTE_FACADE_JS
        .replace("__UPDATE_INFO__", &update_lit)
        .replace("__LINKS__", &links_lit)
        .replace("__SESSIONS__", &sessions_lit)
        // 产物下载路径由壳注入（与 lib/artifacts.mjs 的 FILE_DOWNLOAD_PATH 同源）：
        // 立面拼下载链接时只读这个值，避免 Rust/JS 两处路径字面量漂移。
        .replace("__FILE_DOWNLOAD_PATH__", FILE_DOWNLOAD_PATH)
        // 品牌图标：远程页没有模块加载器，把同一份 brand-marks.json 直接注进来。
        .replace("__BRANDS__", BRAND_MARKS)
        // 品牌 mark 是随 App 打包的静态资源（构建期从 dsh-claude-style 裁好）：
        // 抽屉在远程页里，跨插件拉图要过鉴权，实测 401，所以只能内联进来。
        .replace("__APP_SETTINGS__", &esc_attr(&app_link(origin, "settings")))
        .replace("__APP_VERSION__", &esc_html(version))
        // 更新入口按 **JS 字面量** 注入（serde_json 带引号）：远程页要拿它当 href 用，
        // 走 esc_attr 的话 `&` 会变成 `&amp;`，拼进脚本里就是个坏地址。
        .replace(
            "__APP_UPDATE__",
            &serde_json::to_string(&app_link(origin, "update"))
                .unwrap_or_else(|_| "\"\"".to_string()),
        );

    // 脚本用占位符替换拼装：不再经过 format!，所以 JS 里的 {} 不用成对转义，
    // 也不需要把整段 CSS 塞进 JS 字符串字面量里——那两种写法都很容易写断。
    INJECT_JS
        .replace("__CSS__", &css_lit)
        .replace("__HTML__", &html_lit)
        .replace("__TOP__", &top_lit)
        .replace("__PLATFORM_LIT__", &platform_lit)
        .replace("__NAME_LIT__", &name_lit)
        .replace("__FACADE__", &facade)
        .replace("__I18N__", &i18n_lit)
        .replace("__SHARED_DRAWER_JS__", &drawer_js)
        .replace("__PIN__", &pin_lit)
        .replace("__DESKTOP__", if cfg!(desktop) { "true" } else { "false" })
        .replace("__CELL__", if cell_label.is_empty() { "false" } else { "true" })
        .replace("__GRID__", if grid_label.is_empty() { "false" } else { "true" })
        .replace("__BG__", BG)
        .replace("__FG__", FG)
        .replace("__LINE__", LINE)
}

/// 抽屉底部的「设置 / 添加电脑」要回到 App 自己的页面——那不是远程页的一屏。
///
/// 桌面端：子 webview 的 `on_navigation` 能拦自定义协议，点一下只切视图、不重载页面。
/// 手机端：主 webview 由 `tauri.conf.json` 建，挂不上导航钩子（`on_navigation` 只在
/// builder 上），所以只能真导航回本地页并带上 `?pocket_view=`，由 `on_page_load`
/// 在 App 页里补一次点击——跨文档导航才会触发 page load，用 `#hash` 是空操作。
pub(crate) fn app_link(_origin: &str, view: &str) -> String {
    if cfg!(desktop) {
        format!("dshpocket://{view}")
    } else {
        // 手机端要**真导航回 App 自己的页面**：远程页 origin 上加 query 只会原地刷新
        // 远程页（服务端不认识 pocket_view），看起来就像「点设置被弹回会话」。
        format!("{APP_PAGE}?pocket_view={view}")
    }
}

/// 切原生时聊天页的落地链接：带上机器与会话定位。
/// 网页模式下 WebView 停在远程 DSH 页，本地页根本没机会记「最近看过哪条」；
/// 壳从远程页 eval 出当前会话后经 shell.viewMode 传进来，本地页据此直接开聊天页。
/// 拼 URL 的活仍只在这一处（SSOT），bridge 与 Kotlin 都不自己拼。
pub(crate) fn app_chat_link(server_id: &str, session_id: &str) -> String {
    let base = app_link("", "chat");
    // serverId 是必须的（本地页要据此找机器）；sessionId 可以空——壳从远程页 eval
    // 拿不到当前会话时（evaluateJavascript 回调丢失/欢迎页无标记），让本地页按
    // lastViewed / sessionsData 兜底，而不是把 serverId 一起丢掉落回裸 chat 空态。
    if server_id.is_empty() {
        return base;
    }
    let mut link = format!(
        "{}{}pocket_server={}",
        base,
        if base.contains('?') { "&" } else { "?" },
        urlencode(server_id),
    );
    if !session_id.is_empty() {
        link.push_str("&pocket_session=");
        link.push_str(&urlencode(session_id));
    }
    link
}

/// App 本地页在手机 WebView 里的地址（Tauri Android 固定用这个 host 供资源）。
const APP_PAGE: &str = "http://tauri.localhost/";

/// 从 App 页地址里认出「要打开哪一屏」。只认 `pocket_view=settings|add` 两个值，
/// 别的查询串一概不理——远程页也可能带 query，别把用户正常打开的会话抢走。
fn app_view_from_url(url: &Url) -> Option<&'static str> {
    url.query_pairs()
        .find(|(k, _)| k == "pocket_view")
        .and_then(|(_, v)| match v.as_ref() {
            "settings" => Some("settings"),
            "add" => Some("add"),
            "chat" => Some("chat"),
            _ => None,
        })
}

/// 在 App 的本地页里「点一下」设置 / 添加电脑。页面自己的按钮已经有完整逻辑
/// （刷新状态、打开编辑框、返回栈），复用它比在壳里手搓一份视图可靠。
/// 按钮是页面模块里绑的，on_page_load 可能比脚本晚到，所以带重试。
fn open_app_view_in_app(app: &AppHandle, view: &str) {
    let id = if view == "add" { "drawerAdd" } else { "drawerSettings" };
    let js = format!(
        "(function(){{var n=0;function go(){{var b=document.getElementById('{id}');\
if(b&&typeof b.click==='function'){{b.click();return;}}\
if(++n<30)setTimeout(go,100);}}go();}})()"
    );
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.eval(&js);
    }
}

/// 老 WebView 的 ECMAScript 补丁：MuMu 等模拟器内置的 Android System WebView 只有
/// Chromium 110，缺 `Promise.withResolvers`（119 才有）。DSH 前端点会话时正好用它，
/// 于是抛 TypeError、会话点不开。这里在每次页面加载后补上，缺什么补什么。
const POLYFILL_JS: &str = include_str!("webview-polyfill.js");

/// 模型品牌图标表：构建期从 dsh-claude-style（MIT）裁出来的 Lobe mark，随 App 打包。
/// 抽屉跑在远程页里，没法跨插件拉图（要过鉴权），所以直接内联进注入脚本。
/// 文件与 app/src/main.js 共用一份，格式校验在 test/guards/brand-marks.test.js。
const BRAND_MARKS: &str = include_str!("../../src/brand-marks.json");

const REMOTE_I18N_KEYS: &[&str] = &[
    "OpenCode Go 额度",
    "diff 回包不是 JSON：{e}",
    "diff 坐标不完整",
    "machine / session 不能为空",
    "{channel} 宿主没有回会话 id",
    "{channel} 建会话失败：{error}",
    "{channel} 拒绝（{code}）：{detail}",
    "{channel} 需要密码或被限速（{code}）",
    "{count} 个",
    "{count} 渠道",
    "{count} 项",
    "{line} 线路回了 {code}",
    "{line} 线路域名解析超时",
    "{line} 线路要求密码：密码可能已更新，或被多次尝试临时锁定",
    "{line}线路不通：{reason}",
    "{line}线路回了 {code}",
    "{name} 线路诊断\\n{detail}",
    "{verb}「{name}」的页面…（{where_to}）",
    "中转通了，但电脑端「公网访问」没开",
    "临期",
    "临期 {count}",
    "交付",
    "产物",
    "产物快照不是合法 JSON：{e}",
    "任务 0·{id}",
    "任务 {count}",
    "会话 id 不能为空",
    "会话产物",
    "会话还在进行中，等它结束再关",
    "侧边栏",
    "公网",
    "关闭分区",
    "内网",
    "内网 {lanMs}ms · 公网 {wanMs}ms",
    "内网不通，改试公网…",
    "写会话缓存失败：{e}",
    "写地址簿失败：{e}",
    "写积分缓存失败：{e}",
    "写视图模式失败",
    "写设置临时文件失败：{e}",
    "分屏定位失败：{e}",
    "分屏改尺寸失败：{e}",
    "切到「{name}」，正在换转发目标",
    "切换中",
    "切换到横屏",
    "切换到竖屏",
    "参数序列化失败：{e}",
    "发现新版本",
    "取更新清单失败：{e}",
    "另一台电脑",
    "另一条线",
    "右侧栏",
    "回包不是合法 JSON",
    "地址不合法：{e}",
    "域名解析失败",
    "域名解析超时",
    "子代理 {count}",
    "密码不对或刚被临时锁定，{left} 秒后自动重试",
    "密码不对或刚被临时锁定，{left} 秒后自动重试；也可以现在在设置里改掉密码",
    "导航 503",
    "展开右侧栏",
    "工作区",
    "工作区 id 不能为空",
    "已是最新版本",
    "已知线路",
    "建会话回包不是合法 JSON",
    "建目录失败：{e}",
    "当前 {current} → 最新 {latest}",
    "当前不在会话全览",
    "当前不在分屏",
    "当前网络：{label}",
    "快照不是合法 JSON：{e}",
    "总积分",
    "手机上没有会话全览",
    "手机上没有分屏",
    "手机没连 Wi-Fi，内网连不上",
    "打不开链接：{e}",
    "打开",
    "打开右侧边栏",
    "打开这条会话失败：{e}",
    "找不到主窗口",
    "找不到共享状态",
    "拉取失败：{e}",
    "拒绝连接（服务没在这台机器上跑）",
    "换电脑，重新载入",
    "探测线路：内网 / 中转 / Tailcat",
    "插件正在读取积分，稍等会自动刷新。",
    "收起右侧栏",
    "收起右侧边栏",
    "改动 {counts}",
    "新建会话失败：{e}",
    "暂无产物",
    "更新清单格式错误：{e}",
    "更新清单缺少版本号",
    "更新清单读取失败：{e}",
    "替换设置文件失败：{e}",
    "月度额度已用 {percent}%",
    "服务器列表解析失败：{e}",
    "未命名渠道",
    "本包积分模块还没加载完，或插件版本过旧。",
    "机器 / 工作区 不能为空",
    "机器 / 路径 不能为空",
    "机器不能为空",
    "横屏模式（电脑版页面）：点此切回竖屏",
    "正在切到「{name}」…",
    "正在打开（{line}）…",
    "正在探测公网…",
    "正在探测内网…",
    "正在新建会话…",
    "正在检查更新…",
    "正在点开会话…",
    "正在连接「{name}」…",
    "没有可显示的账号",
    "没有可用线路",
    "没有配置{line}地址",
    "没有配置目录：{e}",
    "没连 Wi-Fi，直接走公网…",
    "清单里没有这一端的安装包",
    "现在没有进行中的会话",
    "电脑不存在",
    "积分",
    "积分快照不是合法 JSON：{e}",
    "稍后",
    "窗口还没准备好",
    "立即更新",
    "竖屏模式：点此切横屏并使用电脑版页面",
    "线路",
    "线路还没探到，先按内网打开…",
    "统一入口回包不是合法 JSON",
    "统一入口回包不是数组",
    "统一入口回包缺少 {key}",
    "网络不可达（多半不在同一个 Wi-Fi）",
    "访问密码已通过（{line}）",
    "证书错误",
    "读 diff 回包失败：{e}",
    "读产物快照失败：{e}",
    "读取失败：{e}",
    "读回包失败：{e}",
    "读建会话回包失败：{e}",
    "读快照失败：{e}",
    "读文件回包失败：{e}",
    "读积分快照失败：{e}",
    "账号",
    "超时（{ms}ms 没响应）",
    "还没有添加电脑",
    "还没有读到积分数据。",
    "还没配更新服务器",
    "这个分区不在全览里",
    "这些电脑都还没有填地址",
    "这台电脑",
    "这台电脑不在地址簿里",
    "这台电脑没有可用的地址",
    "这台电脑还没填地址或密码",
    "这条线的密码变了，改走{other_label}…",
    "这次的更新清单里没有写变更说明。",
    "远程侧栏切换失败：{e}",
    "连接被中断",
    "退出分屏",
    "限流",
    "页面已加载，正在等插件就绪…",
    "页面已在中继上，只换线路",
    "页面已在当前电脑上，直接点开会话…",
    "页面已打开",
];
/// 注入到远程页面的脚本（webview.eval 直接执行，所以这里就是普通 JS，不是字符串字面量）。
const INJECT_JS: &str = r#"
(function () {
  // 切机器时主 webview 常常复用同一个文档，而注入是幂等的（下面 `#__pocket_bar`
  // 已存在就 return）。顶栏标题有 MutationObserver 盯着 <title> 会自己刷新，平台
  // 图标却只在首次注入时写过一次——不重算就会一直画着上一台电脑的图标。所以先对齐
  // 图标与兜底机器名，再走幂等分支。
  var priorTop = document.getElementById('__pocket_top');
  if (priorTop) {
    var priorPlatform = __PLATFORM_LIT__;
    var priorAv = priorTop.querySelector('.av');
    if (priorAv && priorPlatform) priorAv.className = 'av ' + priorPlatform;
    var priorName = __NAME_LIT__;
    var priorNm = priorTop.querySelector('[data-pd-title]');
    // 会话标题会盖掉这个兜底，但切到没有会话标题的机器时要靠它。
    if (priorNm && priorName) priorNm.setAttribute('data-pd-fallback', priorName);
  }
  if (document.getElementById('__pocket_bar')) return;
  // 桌面端（Mac / Windows 的 Tauri 窗口）标记：由 Rust 侧按 cfg!(desktop) 注入。
  // 桌面窗口永远是「横向」，不能再用 matchMedia 判断形态。
  var IS_DESKTOP = __DESKTOP__;
  var bar = 'calc(40px + env(safe-area-inset-bottom,0px))';
  var style = document.createElement('style');
  style.id = '__pocket_bar_style';
  style.textContent = __CSS__;
  document.head.appendChild(style);

  var host = document.createElement('div');
  host.id = '__pocket_bar';
  host.style.cssText = 'position:fixed;z-index:2147483647;left:0;right:0;bottom:0;box-sizing:border-box;'
    + 'height:' + bar + ';padding:0 8px env(safe-area-inset-bottom,0px);display:flex;align-items:center;gap:6px;'
    + 'background:__BG__;color:__FG__;border-top:1px solid __LINE__;'
    + 'font:12px/1.3 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif';
  host.innerHTML = __HTML__;
  document.documentElement.appendChild(host);

  // 共享抽屉的底栏与浮窗根节点：drawer.js 按 data-pocket-footbar / data-pocket-live-panel
  // 找到它们并渲染桌面底栏与胶囊浮窗。桌面保持底栏设计，胶囊是浮窗唯一入口。
  var footRoot = document.createElement('div');
  footRoot.id = '__pocket_footbar';
  footRoot.setAttribute('data-pocket-footbar', '');
  document.documentElement.appendChild(footRoot);
  var panelRoot = document.createElement('div');
  panelRoot.id = '__pocket_live_panel';
  panelRoot.setAttribute('data-pocket-live-panel', '');
  document.documentElement.appendChild(panelRoot);
  // 左侧竖条：点会话后主 WebView 会导航到这一页，本地壳的竖条随之消失。
  // 远程页自己也要有一根，用户才不会觉得「侧边栏不见了」。
  var railRoot = document.createElement('div');
  railRoot.id = '__pocket_rail';
  railRoot.setAttribute('data-pocket-rail', '');
  document.documentElement.appendChild(railRoot);
  if (IS_DESKTOP) document.documentElement.setAttribute('data-pocket-desktop', '1');
  // 会话全览：标记这一格是全览格，底栏才显示「关闭分区」键（普通页面不带这个属性）。
  var IS_CELL = __CELL__;
  if (IS_CELL) document.documentElement.setAttribute('data-pocket-cell', '1');

  // 顶部标题行：手机整屏看一台机器时才出现（分屏/横屏/桌面由 CSS 隐藏），
  // 让用户随时知道「现在看的是哪台电脑、走的哪条线」。
  var top = document.createElement('div');
  top.id = '__pocket_top';
  top.innerHTML = __TOP__;
  document.documentElement.appendChild(top);

  // 标题行放的是**当前会话标题**：DSH 会把它写进 document.title（`标题 — 产品名`），
  // 这里剥掉产品名再用；切会话时 title 会变，所以盯住 <title> 而不是只读一次。
  var titleEl = top.querySelector('[data-pd-title]');
  function syncTitle() {
    if (!titleEl) return;
    var raw = (document.title || '').trim();
    var cut = raw.split(/\s+[—\-|·]\s+/)[0].trim();
    var fallback = titleEl.getAttribute('data-pd-fallback') || '';
    var next = cut || fallback;
    if (next && titleEl.textContent !== next) titleEl.textContent = next;
  }
  syncTitle();
  try {
    var headObs = new MutationObserver(syncTitle);
    headObs.observe(document.head, { subtree: true, childList: true, characterData: true });
    document.addEventListener('pagehide', function () { headObs.disconnect(); });
  } catch (e) {}
  setTimeout(syncTitle, 800);
  // 分屏形态开关：注入是幂等的（已有 #__pocket_bar 就 return），
  // 而「进/退分屏」发生在页面已经活着之后，所以形态必须能被重复调用切换。
  window.__pocketSetSplit = function (on) {
    var root = document.documentElement;
    if (on) root.setAttribute('data-pocket-split', '1');
    else root.removeAttribute('data-pocket-split');
    // 分屏时底栏更矮（30px 热区），--pocket-bar-h 要跟着重算，
    // 否则页面底部会空出 40px 的一条白带。
    try {
      var h = on ? 34 : (host.offsetHeight || 44);
      root.style.setProperty('--pocket-bar-h', h + 'px');
    } catch (e) {}
  };

  // 「关闭分区」可用态由 Rust 权威判据推过来（会话结束才亮）：注入是幂等的，
  // 之后每轮 sync_overview 会再调一次这个函数，不能只在模板里写死 disabled。
  window.__pocketSetCellClosable = function (closable) {
    var btn = document.getElementById('__pocket_cell_close');
    if (!btn) return;
    btn.setAttribute('aria-disabled', closable ? 'false' : 'true');
    btn.classList.toggle('cell-close-off', !closable);
  };

  // 布局退出键：会话 id 必须在点击那一刻从这一格页面读，不能注入时烘死——
  // 用户可能在格内换过会话，格子的 OverviewCell.session_id 已经过期。
  var gridExit = document.getElementById('__pocket_grid_exit');
  if (gridExit) gridExit.addEventListener('click', function () {
    var sid = '';
    try { sid = pocketCurrentSession() || ''; } catch (e) {}
    var label = gridExit.getAttribute('data-grid-label') || '';
    gridExit.setAttribute('href', 'dshpocket://exit-grid?label=' + encodeURIComponent(label)
      + '&session=' + encodeURIComponent(sid));
  }, true);

  // 横屏：底栏上下两栏、DSH 视窗按 16:9 居中装箱。
  // 方向可能来自原生桥（点了横竖屏按钮），也可能是用户自己转了屏幕，两种都认。
  //
  // 桌面端（Mac / Windows）例外：窗口天然是横的，matchMedia 恒为 landscape，
  // 于是永远走「右侧 56px 竖栏」。用户要的是桌面上也用底部横栏，所以这里
  // 直接按 IS_DESKTOP 把 on 钉成 false —— 竖栏那套 CSS 只在手机横屏生效。
  function syncLand() {
    // 只认物理方向：原生桥在「刚转屏、WebView 还没绑上」时会返回 false，
    // 那会让横屏被当成竖屏（同一台机器一会儿桌面版一会儿手机版）。
    var on = IS_DESKTOP ? false : (window.matchMedia ? matchMedia('(orientation: landscape)').matches : false);
    // 横屏没有底栏（左右两条竖栏），不再给页面留底部高度。
    var h = on ? 0 : (host.offsetHeight || 44);
    document.documentElement.style.setProperty('--pocket-bar-h', h + 'px');
    document.documentElement.setAttribute('data-pocket-land', on ? '1' : '0');
    host.setAttribute('data-land', on ? '1' : '0');
    // 横屏要的是「电脑版布局」，而布局模式由插件按 ?dsh-layout= 决定（优先级最高），
    // 光换 UA 不改这个参数没有用。竖屏再切回 mobile。
    // 真正的「电脑版」不只是换 UA：要让 CSS 视口就是桌面宽度，否则媒体查询仍按手机算。
    // 做法同 Chrome 的「请求桌面网站」——把 layout viewport 设成 1280，再由 WebView 缩放适配。
    //
    // 桌面端整段跳过：桌面 WebView 的视口本来就是窗口宽度（远大于 1023），
    // 强行改成 1280 + 缩放会让页面按手机宽度重新栅格化，字变小、布局变窄，
    // 还会把用户 URL 里的 dsh-layout 悄悄删掉。
    if (IS_DESKTOP) return;
    // 原生壳（安卓 App）自己管视口：横屏靠物理收窄 WebView 让页面按 device-width 重排。
    // 这里若再把 meta 抢回 width=1280，物理收窄触发的 resize 会调用 syncLand，
    // Android WebView 不重新应用动态 initial-scale，页面又按 1280 CSS 全宽排版，
    // 抽屉与正文之间就露出白带（用户真机 0.3.114 报告）。布局参数/localStorage 段照常写。
    if (!window.__pocketNativeViewport) {
      try {
        var meta = document.querySelector('meta[name="viewport"]');
        if (!meta) {
          meta = document.createElement('meta');
          meta.setAttribute('name', 'viewport');
          (document.head || document.documentElement).appendChild(meta);
        }
        var wantMeta;
        if (on) {
          var screenW = (window.screen && screen.width) ? screen.width : innerWidth;
          // Web 版（非原生壳）没有物理窄化的能力，仍用 1280 + 缩放这一套。
          var rail = Number(window.__pocketRailCss) || 0;
          var drawer = Number(window.__pocketDrawerCss) || 0;
          var avail = Math.max(320, screenW - rail - drawer);
          var fit = Math.min(1, Math.round((avail / 1280) * 10000) / 10000);
          wantMeta = 'width=1280, initial-scale=' + fit + ', maximum-scale=' + fit;
        } else {
          wantMeta = 'width=device-width, initial-scale=1, viewport-fit=cover';
        }
        if (meta.getAttribute('content') !== wantMeta) meta.setAttribute('content', wantMeta);
      } catch (e) {}
    }
    // 不再为了切布局去重载页面：插件自己监听 (max-width:1023px) 的变化并挂载/卸载手机样式，
    // 我们只改 layout viewport 宽度就够了；重载才是「横切竖后底栏很久才出来」的原因。
    // 布局参数与 localStorage 都跟着方向写死：插件的 resolveLayout 三个来源
    // （URL > localStorage > matchMedia）必须一致。只删参数又清记忆，首帧就会
    // 按窄视口回落成手机版——横屏切机器就是这样「电脑版变手机版」的。
    try {
      var want = on ? 'desktop' : 'mobile';
      var u = new URL(location.href);
      if (u.searchParams.get('dsh-layout') !== want) {
        u.searchParams.set('dsh-layout', want);
        history.replaceState(null, '', u.toString());
      }
      localStorage.setItem('dsh-pocket.layout', want);
    } catch (e) {}
  }
  syncLand();
  // 原生壳横屏要让出右侧竖轨时，得让页面按「屏幕宽 - 竖轨」重算 initial-scale 再跑一次。
  // 函数定义在这个闭包里，外面调不到（实测远程页上 typeof syncLand === 'undefined'），
  // 所以挂一个入口出去；名字带 pocket 前缀，避免和宿主自己的全局撞车。
  window.__pocketSyncLand = syncLand;
  window.addEventListener('orientationchange', function () { setTimeout(syncLand, 150); });
  window.addEventListener('resize', function () { syncLand(); });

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
  // 右侧栏此刻是不是展开的。窄屏下右栏是官方**浮层**形态：浮层开着的时候
  // frame 上的 data-rightbar-collapsed 仍然是 "true"、右栏列宽仍然是 0
  // （真机实测），拿它俩判开合会永远判成「关着」，于是每次都去点「打开」——
  // 表现就是按钮只能展开、收起按了没反应。真信号只有浮层自己的
  // data-sidebar-right-open，全屏形态再算上 data-rightbar-fullscreen。
  function rightbarOpen() {
    var panel = document.querySelector('[data-sidebar-right-panel]');
    if (panel && panel.hasAttribute('data-sidebar-right-open')) return true;
    var frame = document.querySelector('[data-mobile-nav="frame"]');
    if (frame && frame.hasAttribute('data-rightbar-fullscreen')) return true;
    var col = document.querySelector('[data-rightbar-col]');
    if (col && col.getBoundingClientRect().width > 4) return true;
    return false;
  }
  var rb = document.getElementById('__pocket_right');
  if (rb) rb.addEventListener('click', function (ev) {
    ev.preventDefault();
    if (rightbarOpen()) {
      // 收起必须点官方那颗「收起右侧边栏」：它同时撤销浮层标记和列折叠。
      // 拿「打开」当开关用不行——浮层标记会留下，面板继续全屏盖着会话页。
      if (!clickLabel([__pocketT('收起右侧边栏'), __pocketT('收起右侧栏')])) {
        // 兜底：它结构上就是个遮罩，Esc 是这类浮层的通用关闭手势。
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      }
    } else if (!clickLabel([__pocketT('打开右侧边栏'), __pocketT('展开右侧栏')])) {
      // 打开那颗没找到时，仍试一次收起那颗：有的布局只有一颗开关按钮。
      clickLabel([__pocketT('收起右侧边栏'), __pocketT('收起右侧栏')]);
    }
  });

  var mb = document.getElementById('__pocket_menu');
  if (mb) mb.addEventListener('click', function (ev) {
    ev.preventDefault();
    // 收起侧边栏必须走 DSH 自己的 toggle：React 的 state 才是抽屉的真相，
    // 直接改 data-sidebar-collapsed 属性只改 DOM，下一帧就被 state 覆盖回去，
    // 表现为「怎么点都收不起来」。
    // 这条按钮被我们隐藏了（手机上不留重复图标），但 display:none 的元素仍然
    // 能派发 click、React 的事件委托照样收到 —— 所以这里不能按可见性筛。
    var t = document.querySelector('[data-mobile-nav="toggle"]');
    if (t && typeof t.click === 'function') { t.click(); return; }
    // 没有注入按钮时（旧版插件 / 别的布局），退到页面自己的图标按钮。
    var icons = document.querySelectorAll('svg[class*="panel-left-outline"]');
    for (var i = 0; i < icons.length; i++) {
      var b = icons[i].closest('button');
      if (b && b.getClientRects().length > 0) { b.click(); return; }
    }
    var f = document.querySelector('[data-mobile-nav="frame"]') || document.querySelector('[data-sidebar-collapsed]');
    if (f) f.toggleAttribute('data-sidebar-collapsed');
  });

  /* 底栏中间的计数胶囊：当前会话「任务 1/3 · 子代理 2」。
     这两个数只有插件进程算得出来——任务清单是 session projection（不进会话列表 summary），
     子代理是**另一个会话**（抽屉里被隐藏），页面 DOM 里都数不到——所以走代理本地端点，
     鉴权用的是同一套（页面自己的 cookie），不额外开后门。
     节奏 4s：数字只在模型写清单/派子代理时变，更快没意义，还费安卓的电。 */
  var liveBox = document.getElementById('__pocket_live');
  var liveTodo = document.getElementById('__pocket_live_todo');
  var liveAgent = document.getElementById('__pocket_live_agent');
  var liveSig = '';
  var liveTimer = 0;
  var liveHttp = 0;

  // 每拍重新抓一次节点：底栏 HTML 与这段脚本谁先落地不该由时序决定。
  // 抓不到就返回 false，下一拍再说——绝不在这一拍里把定时器弄死。
  function pocketLiveBoxes() {
    liveBox = document.getElementById('__pocket_live');
    liveTodo = document.getElementById('__pocket_live_todo');
    liveAgent = document.getElementById('__pocket_live_agent');
    return !!liveBox;
  }

  /* 当前正在看的那条会话。按可靠性排（抽屉高亮与底栏计数都用它）：
       ① 宿主标在对话容器上的 data-conversation-session —— 屏幕上看的是谁就是谁
       ② 侧栏里被标成当前行的那条（这一版没有标记，留着防宿主以后加回来）
       ③ 壳打开会话时写的 window.__pocketCurrentSession（走 eval，地址栏不会有 session=）
          分屏时每格各写各的，所以它排在持久化来源之前
       ④ 宿主持久化的 dsh.sessions.current
          它只是「上次在侧栏点过谁」，从抽屉或链接进别的会话时不更新，会落后
       ⑤ 地址栏的 session=（从抽屉点别的电脑的会话时会带上）
     只留这一处实现：抽屉与胶囊各写一份就会各错各的。 */
  function pocketCurrentSession() {
    try {
      var shown = document.querySelector('[data-conversation-session]');
      var shownId = shown && shown.getAttribute('data-conversation-session');
      if (shownId) return String(shownId);
    } catch (e) {}
    try {
      var marked = document.querySelector('[data-session-id][aria-current="true"],[data-session-id][aria-selected="true"],[data-session-id].active');
      var id = marked && marked.getAttribute('data-session-id');
      if (id) return id;
    } catch (e) {}
    if (window.__pocketCurrentSession) return String(window.__pocketCurrentSession);
    try {
      var raw = window.localStorage ? localStorage.getItem('dsh.sessions.current') : '';
      var saved = raw ? JSON.parse(raw) : null;
      if (saved && saved.sessionId) return String(saved.sessionId);
    } catch (e) {}
    try {
      var m = /[?&]session=([^&#]+)/.exec(location.search || '');
      if (m) return decodeURIComponent(m[1]);
    } catch (e) {}
    return '';
  }

  // 取不到数字时也要说话：「—」是没有会话，「!401」/「!net」是请求没成，
  // 「任务 0·1a2b3c」是请求成了但会话说没有任务（带上 id 末六位，能看出认成了哪条）。
  // 这三种都藏起来的话，线上只能对着一个空格子猜。
  function pocketLiveNote(note) {
    liveBox.removeAttribute('hidden');
    liveTodo.removeAttribute('hidden');
    liveTodo.textContent = note;
    liveAgent.setAttribute('hidden', '');
  }

  function pocketLiveRender(data, sid, status) {
    if (!liveBox) return;
    var todos = (data && data.todos) || null;
    var agents = (data && data.agents) || null;
    var tTotal = todos ? todos.total | 0 : 0;
    var tDone = todos ? todos.completed | 0 : 0;
    var aTotal = agents ? agents.total | 0 : 0;
    var aRun = agents ? agents.running | 0 : 0;
    var note = '';
    if (!data) note = '!' + (status || 'net');
    else if (!tTotal && !aTotal) note = __pocketT('任务 0·{id}', { id: String(data.sessionId || sid || '').slice(-6) });
    var sig = note + '|' + tTotal + '|' + tDone + '|' + aTotal + '|' + aRun;
    if (sig === liveSig) return; // 没变就不动 DOM：每 4s 改文本会让安卓的排版一直重算
    liveSig = sig;
    if (note) {
      pocketLiveNote(note);
      return;
    }
    liveBox.removeAttribute('hidden');
    if (tTotal) {
      liveTodo.removeAttribute('hidden');
      liveTodo.textContent = __pocketT('任务 {count}', { count: tDone ? tDone + '/' + tTotal : String(tTotal) });
    } else {
      liveTodo.setAttribute('hidden', '');
    }
    if (aTotal) {
      liveAgent.removeAttribute('hidden');
      liveAgent.textContent = __pocketT('子代理 {count}', { count: aRun ? aRun + '/' + aTotal : String(aTotal) });
      if (aRun) liveAgent.className = 'pbc-i run';
      else liveAgent.className = 'pbc-i';
    } else {
      liveAgent.setAttribute('hidden', '');
    }
  }

  // 认不出当前会话时只挂一个「—」：既不给上一个会话的旧数字，也不整颗消失。
  // 消失和「真没有任务」长得一模一样，线上只能靠猜是哪一端断了。
  function pocketLiveDash() {
    if (liveSig === '—') return;
    liveSig = '—';
    pocketLiveNote('—');
  }

  // 页面认出「现在看的是哪条会话」就报给原生。壳原来只在点开会话时才记这条，
  // 于是直连、切机器、或在宿主里自己切过之后，底栏进度一直空着——要等用户
  // 去抽屉里点一下那条会话才有数。只报变化，不每次 tick 都喊一嗓子。
  var liveSidSent = '';
  function pocketNoteSession(sid) {
    if (!sid || sid === liveSidSent) return;
    var ui = window.PocketUI;
    if (!ui || typeof ui.noteSession !== 'function') return;
    try {
      ui.noteSession(sid);
      liveSidSent = sid;
    } catch (e) {}
  }

  // 原生壳重挂（切日夜）后收不到第二次上报：上面的去重让同一个会话只喊一次。
  // 壳装好后主动问一句，才有东西把胶囊和标题补回来。
  window.__pocketSessionNow = function () {
    try {
      return pocketCurrentSession() || '';
    } catch (e) {
      return '';
    }
  };

  function pocketLiveTick() {
    if (!pocketLiveBoxes()) return;
    var sid = pocketCurrentSession();
    if (!sid) {
      pocketLiveDash();
      return;
    }
    pocketNoteSession(sid);
    try {
      fetch('/__dsh-pocket/live?session=' + encodeURIComponent(sid), {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { accept: 'application/json' }
      }).then(function (r) {
        liveHttp = r ? r.status : 0;
        return r && r.ok ? r.json() : null;
      }).then(function (d) {
        pocketLiveRender(d, sid, liveHttp);
      }).catch(function () {
        liveHttp = 0;
        pocketLiveRender(null, sid, 'net');
      });
    } catch (e) {
      pocketLiveRender(null, sid, 'net');
    }
  }

  // 底栏那颗计数胶囊点一下 = 展开/收起页面里的任务清单：进度就摆在眼前，
  // 不该为了看一眼它先开抽屉再滑回去。钩子只认宿主自己的 data-testid，
  // CSS module 的哈希类名每次升级都会变（见 AGENTS.md 移动端样式钩子）。
  var TODO_PANEL_SELECTOR = '[data-testid="todo-panel"] button';
  window.__pocketToggleTodos = function () {
    try {
      var btn = document.querySelector(TODO_PANEL_SELECTOR);
      if (!btn) return false;
      btn.click();
      return true;
    } catch (e) {
      return false;
    }
  };

  function pocketLiveStart() {
    if (liveTimer || !liveBox) return;
    pocketLiveTick();
    liveTimer = setInterval(pocketLiveTick, 4000);
  }

  pocketLiveBoxes();
  // 先摆一个「…」：它证明这段脚本确实跑到了底栏这一步。
  // 手机上一片空白时，有没有这个字直接分成两种故障——脚本没跑到，还是请求没成。
  if (liveBox && !liveSig) pocketLiveNote('…');
  if (!liveBox) {
    // 底栏还没落地：半秒后再试一次，别让整颗胶囊因为一次时序错过就永远不出现。
    setTimeout(function () { if (pocketLiveBoxes()) pocketLiveStart(); }, 500);
  }
  if (liveBox) {
    // 原生壳里这颗胶囊被隐藏（底栏归原画画），点击从 FootBarView 走进来，
    // 走的是同一个 window.__pocketToggleTodos。
    liveBox.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      window.__pocketToggleTodos();
    });
    pocketLiveStart();
    // 页面在后台（锁屏、切走）时停表：安卓 WebView 里定时器照跑，白烧电
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        if (liveTimer) {
          clearInterval(liveTimer);
          liveTimer = 0;
        }
      } else {
        pocketLiveStart();
      }
    });
  }

  // 远程页拿不到 ESM 的 t()；把翻译结果按 key 烘成局部表，供共享抽屉的 dk() 读取。
  window.__pocketT = function (key) {
    var table = __I18N__;
    return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : key;
  };
  // 共享抽屉真源：本地页 import 的是 app/src/drawer/drawer.js，远程页没有 ESM 加载器，
  // Rust 在编译期把同一个文件去掉 export 行后注入这里，求值时挂出 window.DshDrawer。
  // 必须在 facade 之前跑：facade 的 adapter 用它 mount 远程抽屉。
  try {
    (function () { __SHARED_DRAWER_JS__ })();
  } catch (e) {}

  __FACADE__

  // 万一还是落到 pocket 密码页：直接填好当前线路的 PIN 并提交，用户不该再手输一遍。
  // 但被限流锁定时绝不自动提交——每次失败都计入限流，反复自动提交只会把锁期一次次续上，
  // 用户看到的是「尝试次数过多，请 27 秒后再试」，而且根本不是他输的密码。
  var locked = /尝试次数过多|Too many attempts/.test(document.body ? document.body.innerText : '');
  var pin = locked ? '' : __PIN__;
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
#__pocket_bar,#__pocket_top,#__pocket_drawer,#__pocket_credits,#__pocket_jump,#__pocket_rail,#__pocket_footbar,.pd-sheet{--bar-bg:#f0eee6;--bar-solid:#f0eee6;--bar-ink:#141413;--bar-dim:#6f6b62;--bar-line:#e2ddd0;--bar-lan:#3f7a5a;--bar-wan:#a06f2c;--bar-relay:#3d6b9e;--bar-tailcat:#6a5acd;--bar-off:#a8493a;--bar-clay:#d97757;--bar-wash:rgba(217,119,87,.24);--bar-current:rgba(20,20,19,.05);--bar-rail:56px;--bar-hit:38px}
@media (prefers-color-scheme:dark){#__pocket_bar,#__pocket_top,#__pocket_drawer,#__pocket_credits,#__pocket_jump,#__pocket_rail,#__pocket_footbar,.pd-sheet{--bar-bg:#262624;--bar-solid:#262624;--bar-ink:#f5f4ef;--bar-dim:#a9a69b;--bar-line:#3a3a36;--bar-lan:#7fb894;--bar-wan:#d9ac6d;--bar-relay:#82aede;--bar-tailcat:#a99cf0;--bar-off:#e0938a;--bar-clay:#e08a67;--bar-wash:rgba(224,138,103,.24);--bar-current:rgba(245,244,239,.07)}}
html,body{height:100% !important;overflow:hidden !important}
body{padding-bottom:calc(40px + env(safe-area-inset-bottom,0px)) !important;box-sizing:border-box !important}
#root{height:100% !important;max-height:100% !important;box-sizing:border-box !important}
#root>*{height:100% !important;max-height:100% !important}

/* ---------- 竖屏底栏：左侧抽屉键 + 侧栏键 / 右侧工具 ---------- */
#__pocket_bar{display:flex;align-items:center;gap:8px;pointer-events:none}
#__pocket_bar .pbl,#__pocket_bar .pbr{pointer-events:auto}
#__pocket_bar .pbl{display:flex;align-items:center;gap:6px;flex:1 1 auto;min-width:0}
#__pocket_bar .pbr{display:flex;align-items:center;gap:4px;flex:0 0 auto;position:relative;padding-left:8px}
/* 底栏右侧原有一道竖分割线（.pbr::before）。44px 高的横条上它只是噪音：
   左边那组是导航、右边那组是工具，靠间距与图标形状已经分得开，去掉更干净。 */
#__pocket_bar .pbr::before{display:none}

/* 底栏中间：当前会话的任务/子代理计数。绝对居中——左边两个键、右边一个键，
   靠 flex 居中会偏出半个图标宽；不接收点击，任何情况下都不抢两侧工具键的触摸。 */
#__pocket_bar .pbc{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);display:flex;align-items:center;gap:9px;max-width:calc(100% - 150px);overflow:hidden;pointer-events:auto;cursor:pointer;-webkit-tap-highlight-color:transparent;color:var(--bar-dim);font-variant-numeric:tabular-nums}
#__pocket_bar .pbc[hidden]{display:none}
#__pocket_bar .pbc-i{flex:0 0 auto;font-size:11px;line-height:1;white-space:nowrap;letter-spacing:.01em}
#__pocket_bar .pbc-i[hidden]{display:none}
/* 有子代理还在跑：字色走线路绿（与「已连接」同色系），扫一眼就知道还在动 */
#__pocket_bar .pbc-i.run{color:var(--bar-lan)}
html[data-pocket-split="1"] #__pocket_bar .pbc-i{font-size:10px}
/* 横屏是左右两条竖栏，中间没有横条可放：胶囊只在竖屏/桌面出现 */
html[data-pocket-land="1"] #__pocket_bar .pbc{display:none!important}


/* 工具键：无边框、圆形热区，按下只有一层极淡的陶土色 */
#__pocket_bar .gear{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;width:var(--bar-hit);height:var(--bar-hit);border-radius:10px;border:0;background:none;padding:0;color:var(--bar-dim);text-decoration:none;cursor:pointer;-webkit-tap-highlight-color:transparent;transition:background .12s ease,color .12s ease}
#__pocket_bar .gear:active{background:var(--bar-wash);color:var(--bar-clay)}
@media (hover:hover){#__pocket_bar .gear:hover{background:var(--bar-current);color:var(--bar-ink)}}

/* ---------- 横屏：没有底栏，左右两条竖栏 ---------- */
html[data-pocket-land="1"] [data-sidebar-mask],html[data-pocket-land="1"] [class*="_drawerMask"],html[data-pocket-land="1"] [class*="_mask"][class*="PIRFFq"],html[data-pocket-land="1"] [class*="scrim"],html[data-pocket-land="1"] [class*="backdrop"]{display:none!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important;background:transparent!important}
html[data-pocket-land="1"] #__pocket_bar{top:0;bottom:0;height:auto!important;background:transparent!important;border:0!important;padding:0!important;display:block!important;pointer-events:none;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}
html[data-pocket-land="1"] #__pocket_bar .pbl,html[data-pocket-land="1"] #__pocket_bar .pbr{position:fixed;top:0;bottom:0;width:var(--bar-rail);max-width:none!important;flex:none!important;display:flex;flex-direction:column;align-items:center;gap:8px;padding:10px 3px 12px;background:var(--bar-solid);pointer-events:auto;box-sizing:border-box}
html[data-pocket-land="1"] #__pocket_bar .pbl{left:0;border-right:1px solid var(--bar-line)}
html[data-pocket-land="1"] #__pocket_bar .pbr{right:0;left:auto;border-left:1px solid var(--bar-line);padding-left:3px;justify-content:flex-end}
html[data-pocket-land="1"] #__pocket_bar .pbr::before{display:none}
/* 最常用的「侧边栏」放在左栏最下——单手握机时正好落在拇指上 */
/* 横屏时页面右上角自带侧边栏按钮，底栏这颗就不需要了 */
html[data-pocket-land="1"] #__pocket_bar #__pocket_menu{display:none!important}
html[data-pocket-land="1"] #__pocket_bar .pbl{justify-content:flex-start;padding-top:14px}
html[data-pocket-land="1"] #__pocket_bar .pbr{justify-content:center}
html[data-pocket-land="1"] #__pocket_bar .pbr .gear{width:44px;height:44px;border-radius:13px}
/* 横屏只有一条 56px 的竖栏：上面是工具键，右下角是左栏那颗抽屉/侧栏键。 */
html[data-pocket-land="1"] #__pocket_bar .pbl{left:auto!important;right:0!important;top:0!important;bottom:0!important;width:var(--bar-rail)!important;display:flex!important;flex-direction:column;align-items:center;justify-content:flex-start;gap:8px;padding:14px 3px 84px!important;background:var(--bar-solid);border-left:1px solid var(--bar-line);border-right:0!important;box-sizing:border-box;pointer-events:none}
html[data-pocket-land="1"] #__pocket_bar .pbr{top:auto!important;bottom:0!important;height:auto!important;padding:6px 3px 14px!important;background:transparent!important;border-left:0!important;justify-content:center;z-index:2}
/* 右栏要真占位：不能靠 body padding —— DSH 的页面骨架用 100vw 铺满，padding 挤不动它，
   栏就变成浮在页面上的浮层盖住右侧（用户点了没反应就是这个）。改成直接把页面骨架的宽度算窄 56px。 */
html[data-pocket-land="1"] body{padding-left:0!important;padding-right:0!important;padding-bottom:0!important;overflow-x:hidden!important}
html[data-pocket-land="1"]:not([data-pocket-native]) body > #root,html[data-pocket-land="1"]:not([data-pocket-native]) body > #root > [data-mobile-nav="frame"],html[data-pocket-land="1"]:not([data-pocket-native]) [data-mobile-nav="frame"],html[data-pocket-land="1"]:not([data-pocket-native]) body > .PIRFFq_frame{width:calc(100vw - var(--bar-rail))!important;max-width:calc(100vw - var(--bar-rail))!important;margin-right:0!important;margin-left:0!important;overflow-x:hidden!important}
/* 双保险：栏本身不吃点击，只有栏里的按钮才吃 —— 万一还有元素压到栏下面，也照样点得到。 */
html[data-pocket-land="1"] #__pocket_bar .pbr{pointer-events:none}
html[data-pocket-land="1"] #__pocket_bar .pbr > *{pointer-events:auto}
/* 横屏已经全屏（系统状态栏隐藏），顶部只需留一点呼吸，不用再顶 30px */
html[data-pocket-land="1"] [data-mobile-nav="frame"]{padding-top:8px!important}
html[data-pocket-land="1"] [data-mobile-nav="frame"] > [class*="_sidebarCol"]{padding-top:0!important}

/* ---------- 桌面端（Mac / Windows 窗口）：恒用底部横栏 ---------- */
/* 桌面窗口永远是「横向」，但形态不该按方向算——它要的就是底部那条横栏。
   竖栏那套（html[data-pocket-land="1"]）只给手机横屏用，这里不用管它，
   因为 INJECT_JS 在桌面端把 data-pocket-land 钉成了 "0"。 */

/* ---------- 分屏：每格只有约 1/N 屏宽，底栏必须瘦身 ---------- */
/* 6 格横排时一格可能只有 200px：抽屉键 + 侧栏键 + 右栏键就占掉 100px 以上，
   分屏时右栏键交给页面自己的按钮，只留抽屉键（换机器/换会话的唯一入口）。 */
html[data-pocket-split="1"] #__pocket_bar{padding:0 4px;gap:4px}
html[data-pocket-split="1"] #__pocket_bar #__pocket_right{display:none!important}
html[data-pocket-split="1"] #__pocket_bar .pbr::before{display:none}
html[data-pocket-split="1"] #__pocket_bar .pbr{padding-left:2px}
html[data-pocket-split="1"] #__pocket_bar .gear{width:30px;height:30px;border-radius:8px}
html[data-pocket-split="1"] #__pocket_bar{--bar-hit:30px}
/* 分屏底栏只有 34px 高，页面底部留白要跟着收——否则底栏下方多出 6px 白带。 */
html[data-pocket-split="1"] body{padding-bottom:34px !important}

/* App 里不需要输入框下面那颗「权限」选择器：手机屏幕就这么点，权限在桌面端调好即可。 */
[data-slot="conversation.input.permission"]{display:none!important}

/* ---------- 会话全览：每格底栏的「关闭分区」键 ---------- */
/* 只有全览格带 data-pocket-cell；单屏 / 一键分屏不显示这颗键。 */
#__pocket_bar .cell-close{display:none}
html[data-pocket-cell="1"] #__pocket_bar .cell-close{display:inline-flex}
/* 会话进行中：Rust 把 aria-disabled 推成 true，钩子加 cell-close-off；
   两层都落到「不吃点击」，避免关掉后又被下一轮同步补回来。 */
#__pocket_bar .cell-close[aria-disabled="true"],#__pocket_bar .cell-close.cell-close-off{opacity:.32;pointer-events:none;cursor:default;color:var(--bar-dim)}

/* 布局退出键：单屏不出现；分屏与全览每格都有，点哪格退哪格。 */
#__pocket_bar .grid-exit{display:none}
html[data-pocket-split="1"] #__pocket_bar .grid-exit,
html[data-pocket-cell="1"] #__pocket_bar .grid-exit{display:inline-flex}

:root{--bar-rail:56px;--pocket-bar-h:calc(40px + env(safe-area-inset-bottom,0px))}
"#;

/// 共享抽屉真源：本地页与远程页必须跑同一份 JS/CSS。远程页没有模块加载器，
/// 于是 Rust 在编译期把这两个文件内联进注入脚本。改动 app/src/drawer/ 下的资产时，
/// 这里随之重新编译，两端不会再各画一套。
const SHARED_DRAWER_JS: &str = include_str!("../../src/drawer/drawer.js");
const SHARED_DRAWER_CSS: &str = include_str!("../../src/drawer/drawer.css");

/// 远程页把共享 JS 当普通 <script> 求值，先把 ESM 的 `export` 行去掉。
/// 只删 export 行，保留 window.DshDrawer 的全局挂载（drawer.js 末尾已有）。
fn strip_drawer_exports(src: &str) -> String {
    src.lines()
        .filter(|line| {
            let trimmed = line.trim_start();
            !(trimmed.starts_with("export ") || trimmed.starts_with("export{"))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// 远程页 App 立面的样式（顶栏 + 抽屉）。只会追加在底栏样式后面，
/// 颜色全部复用 --bar-* 变量：远程页没有 App 本地页的 --paper/--ink。
/// 安卓原生壳接管 UI 之后，注入的顶栏 / 底栏 / 抽屉整体隐藏。
///
/// 只藏不删：桌面端还在用同一份注入，且删注入要同步改十几条钉字面量的 Rust 断言。
/// `display:none` 之后这些节点不再参与布局与合成，页面只剩 DSH 自己的内容。
/// 不写 `transform`，避免动 DSH 自己的合成层。
/// 落到本地页（`tauri.localhost`）时挂的标记：让 `app/src/style.css` 收起尚未原生的
/// 那一圈 Web 壳（顶栏、抽屉、遮罩），只留下页面本体。
#[cfg(mobile)]
const NATIVE_SHELL_LOCAL_JS: &str = "document.documentElement.classList.add('native-shell');";

#[cfg(mobile)]
const NATIVE_SHELL_CSS: &str = r#"
#__pocket_top,#__pocket_bar,#__pocket_live,#__pocket_drawer,#__pocket_mask{display:none!important}
/* 底栏 DOM 已经隐藏，BAR_CSS 给 body 留的 40px 让位就成了纯白带。
   --pocket-bar-h 由注入 JS 写成 inline 值，只有 !important 压得住。 */
body{padding-bottom:0!important}
html{--pocket-bar-h:0px!important}
html.pd-open body > *{transform:none!important}
/* 原生抽屉是覆盖层，另画在 WebView 之外：页面骨架一旦按 pd-dock 垫出 --pd-w，
   那一条内边距就是纯空白（抽屉本体已 display:none）。真机横屏左侧 320px 白条即此。
   原生壳开关抽屉只调 __pocketDrawer.sync()，不摘 pd-dock 类，所以这里必须归零。 */
html.pd-dock [data-mobile-nav="frame"],html.pd-dock *:has(> [data-shell-overlay]){padding-left:0!important}
/* DSH 网页给自带顶栏写了 margin-top:-7px，原本是给 App 顶栏留 7px 重叠。
   安卓原生壳不注入桌面顶栏，负边距把网页顶栏拉出屏幕顶部。这里只抵消负边距，
   顶栏照常显示并按屏幕宽度自适应；同权重 !important，NATIVE_SHELL_CSS 最后拼接故生效。 */
body [data-mobile-nav="frame"] [data-phase] header{margin-top:0!important}
"#;

#[cfg(not(mobile))]
const NATIVE_SHELL_CSS: &str = "";

/// 安卓上是空的常量，桌面端不用；加这个只为让 `eval` 的调用点两边都能编译。
#[cfg(not(mobile))]
const NATIVE_SHELL_LOCAL_JS: &str = "";

/// 桌面壳注入的顶栏标题行（#__pocket_top）需要 DSH 网页自己让位：网页顶栏压零、
/// 标题隐藏，避免两条标题叠在一起。安卓原生壳不注入那条标题行，网页顶栏必须完整
/// 显示并按屏幕宽度自适应，所以这段 CSS 只在桌面壳形态拼接进注入脚本。
const REMOTE_HEADER_YIELD_CSS: &str = r#"
body{padding-top:var(--pocket-top-h) !important}
/* DSH 自己的手机头部已经让位给这条标题行，它若再留一份安全区就是双份留白 */
[data-mobile-nav="frame"]{padding-top:0 !important}
/* 标题被藏掉之后那块高度必须一起收掉，否则顶部留一条空白带。
   注意不能用 `>`：宿主的 header 在 frame > centerCol > mainPanel > header，
   隔着两层，子选择器一个都匹配不到——这正是之前「标题删了、位置还在」的原因。 */
[data-mobile-nav="frame"] [class*="_header"],
[data-mobile-nav="frame"] [class*="_top"]{padding-top:0 !important;padding-bottom:0 !important;min-height:0 !important}
[data-mobile-nav="frame"] [class*="_header"]:empty,
[data-mobile-nav="frame"] [class*="_headerBlank"]{display:none !important}
[data-mobile-nav="frame"] [class*="_headerLeading"],
[data-mobile-nav="frame"] [class*="_titleRow"]{margin:0 !important}
/* 宿主自己的会话标题与我们注入的顶栏重复：手机上一行只留它的按钮，标题让位。
   只认手机壳（data-mobile-nav="frame"），桌面版标题栏是它自己的信息架构，不动。 */
[data-mobile-nav="frame"] [class*="_titleCluster"]{display:none!important}
[data-mobile-nav="frame"] [class*="_titleRow"]{padding-inline-start:0!important;justify-content:flex-end;gap:0}
"#;

const REMOTE_FACADE_CSS: &str = r#"
/* ---------- 远程页 App 立面：顶部标题行 + 工作区抽屉 ---------- */
/* 标题行只留必要的一点点顶部留白：安全区再减 10px，剩下的刚好压住状态栏文字。 */
/* 字体只在这里定义一次：注入到远程页，宿主没有 App 的变量，必须自带。
   与本地页同一套（衬线标题 / 中性无衬线正文 / 等宽数字）。 */
html{--pd-serif:"Tiempos Text","Copernicus","New York","Iowan Old Style","Source Serif 4","Songti SC",Georgia,serif;
  --pd-sans:"Styrene B","Inter",-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Segoe UI",system-ui,sans-serif;
  --pd-mono:"JetBrains Mono",ui-monospace,"SF Mono",Menlo,"Cascadia Mono",monospace;
  --pocket-top-h:calc(44px + max(0px, env(safe-area-inset-top,0px) - 10px))}
#__pocket_top{position:fixed;top:0;left:0;right:0;z-index:2147483646;display:flex;align-items:center;gap:9px;height:var(--pocket-top-h);box-sizing:border-box;padding:max(0px, env(safe-area-inset-top,0px) - 10px) 14px 0;background:var(--bar-solid);border-bottom:1px solid var(--bar-line);color:var(--bar-ink);font:12px/1.3 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
/* 标题左边的平台图标：mac 苹果 / win 四格 / 未知显示器。mask + currentColor，
   深浅主题与离线态都自动跟随，不再用首字母方块。 */
#__pocket_top .av{flex:0 0 auto;align-self:center;width:20px;height:20px;margin-top:1px;background:currentColor;color:var(--bar-ink);
  -webkit-mask-repeat:no-repeat;mask-repeat:no-repeat;-webkit-mask-position:center;mask-position:center;
  -webkit-mask-size:contain;mask-size:contain}
#__pocket_top .av.mac{-webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='black' d='M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701'/%3E%3C/svg%3E");mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='black' d='M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701'/%3E%3C/svg%3E")}
#__pocket_top .av.win{-webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='black' d='M0 3.449L9.75 2.1v9.451H0m10.949-9.602L24 0v11.4H10.949M0 12.6h9.75v9.451L0 20.699M10.949 12.6H24V24l-12.9-1.801'/%3E%3C/svg%3E");mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='black' d='M0 3.449L9.75 2.1v9.451H0m10.949-9.602L24 0v11.4H10.949M0 12.6h9.75v9.451L0 20.699M10.949 12.6H24V24l-12.9-1.801'/%3E%3C/svg%3E")}
#__pocket_top .av.linux,#__pocket_top .av.unknown{border:1.5px solid currentColor;border-radius:3px;height:14px;background:none}
#__pocket_top .nm{flex:0 1 auto;min-width:0;align-self:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:600 14.5px/1.15 var(--pd-serif)}
/* 内网/公网各一行，右对齐：两条线的延迟同时可见，不用点开抽屉才知道另一条通不通 */
#__pocket_top .meta{display:inline-flex;align-items:center;gap:5px;justify-content:flex-end;align-self:center;font:9.5px/1.12 var(--pd-mono);color:var(--bar-dim);flex:0 0 auto;margin-left:auto;white-space:nowrap}
#__pocket_top .meta .line{display:inline-flex;align-items:baseline;gap:4px}
#__pocket_top .meta .line .v{text-align:right;line-height:1;font-variant-numeric:tabular-nums}
#__pocket_top .meta .line .k{line-height:1;opacity:.75}
#__pocket_top .meta .line.lan{color:var(--bar-lan)}
#__pocket_top .meta .line.relay{color:var(--bar-relay)}
#__pocket_top .meta .line.tailcat{color:var(--bar-tailcat)}
#__pocket_top .meta .line.off{color:var(--bar-off)}
#__pocket_top .meta .line.switching{color:var(--bar-dim)}
#__pocket_top .meta .line.switching .v{opacity:.9}
/* 抽屉宽度同时决定「正文被推开多少」，所以只在这里定义一次 */
html{--pd-w:min(80vw,320px)}
/* 推送式抽屉：推开的是正文本身，遮罩只负责接「点一下就关」，不再压暗——
   暗色遮罩会把用户刚看的位置盖掉，也让人误以为被弹窗占了。 */
#__pocket_mask{position:fixed;inset:0;z-index:2147483646;display:none;background:none}
#__pocket_mask.open{display:block}
/* 桌面窗口天然横屏，用户在 DSH 视窗里点一下是常事（选中文字 / 点输入框）。
   这层「点外面关」的透明命中层不能盖在正文上，否则点视窗就会把抽屉收掉。
   只有手机竖屏的推送式抽屉需要它；桌面端整层不显示。 */
html[data-pocket-desktop="1"] #__pocket_mask{display:none!important}
#__pocket_drawer{position:fixed;top:0;bottom:0;left:0;z-index:2147483647;width:var(--pd-w);display:flex;flex-direction:column;box-sizing:border-box;padding-top:env(safe-area-inset-top,0px);background:var(--bar-solid);border-right:1px solid var(--bar-line);color:var(--bar-ink);transform:translateX(-100%);transition:transform .2s ease;font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
/* 共享抽屉（drawer.css）的 .dsh-drawer-root 是实际挂载根：远程页里它就是 #__pocket_drawer。
   这里显式放开高度与布局，覆盖共享资产里给本地页准备的 display:none 收起态；
   开合由 .is-open 类驱动（同本地页），不再靠旧 facade 的 .open 类。 */
#__pocket_drawer.dsh-drawer-root{display:flex!important;height:100%!important;width:var(--pd-w)!important;max-width:none!important;transform:translateX(-100%)}
#__pocket_drawer.dsh-drawer-root.is-open{transform:none}
/* 桌面端：旧注入底栏整条退役，改由共享底栏接管。
   旧底栏的 z-index 是 2147483647，比共享底栏高一级，不隐藏就会把新底栏整个盖住
   （表现：底栏在、但缺左侧工作区/侧边栏键与中间胶囊）。 */
html[data-pocket-desktop="1"] #__pocket_bar{display:none!important}
/* 共享底栏：常驻，胶囊是浮窗唯一入口。 */
#__pocket_footbar{position:fixed;left:var(--dsh-rail-w,70px);right:0;bottom:0;height:44px;z-index:2147483647;pointer-events:none}
#__pocket_footbar .dsh-drawer-footbar-row{height:100%}
/* 抽屉展开时底栏跟着右移：否则最左侧那颗「收起抽屉」的键会被抽屉压在下面，
   用户只能靠点正文或返回键关，感觉像「收不起来」。 */
html.pd-open #__pocket_footbar{left:calc(var(--dsh-rail-w,70px) + var(--pd-w))!important}
/* 竖条全局只有本地页一份：任何远程页都不画竖条。 */
#__pocket_rail{display:none!important}
/* 分屏格：每格一份工作区抽屉 + 底栏（底栏中间是会话进度，必须每格都有）。 */
/* 全览格：不要左抽屉（格子窄，抽屉会盖住内容），但保留底栏显示进度。 */
html[data-pocket-cell="1"] #__pocket_drawer{display:none!important}
/* 整窗远程页：抽屉与竖条是「顶开」而不是盖住内容。 */
html[data-pocket-desktop="1"]:not([data-pocket-split="1"]):not([data-pocket-cell="1"]) body{padding-left:var(--dsh-rail-w,70px)!important;box-sizing:border-box}
html[data-pocket-desktop="1"].pd-open:not([data-pocket-split="1"]):not([data-pocket-cell="1"]) body{padding-left:calc(var(--dsh-rail-w,70px) + var(--pd-w))!important}
/* 左侧竖条：远程页自己也要有，点会话导航过来后用户才不会觉得「侧边栏不见了」。 */
#__pocket_rail{position:fixed;top:0;bottom:0;left:0;width:var(--dsh-rail-w,70px);z-index:2147483647;pointer-events:auto}
#__pocket_rail .dsh-drawer-rail-tool{pointer-events:auto}
/* 共享 CSS 给整根竖条加了 pointer-events:none（为浮窗层准备的），
   远程页这里必须覆盖回 auto，否则按钮命中测试落到 BODY，点/hover 全没反应。 */
#__pocket_rail.dsh-drawer-rail{pointer-events:auto!important}
/* 抽屉让开竖条：远程页的抽屉从 70px 起，与本地页同口径。 */
#__pocket_drawer.dsh-drawer-root{left:var(--dsh-rail-w,70px)!important}
/* 正文让开竖条（+抽屉）：桌面端竖条常驻，正文始终从竖条右侧开始；
   抽屉展开时再多让出一条抽屉宽。用 padding 而不是 transform，避免 fixed 子层错位。 */
html{--dsh-rail-w:70px}
/* 单屏远程页让开本地壳的竖条（+抽屉）。分屏/全览格在内容区里，格内不再让位。 */
html[data-pocket-desktop="1"]:not([data-pocket-split="1"]):not([data-pocket-cell="1"]) [data-mobile-nav="frame"],
html[data-pocket-desktop="1"]:not([data-pocket-split="1"]):not([data-pocket-cell="1"]) *:has(> [data-shell-overlay]){box-sizing:border-box!important;padding-left:var(--dsh-rail-w,70px)!important}
html[data-pocket-desktop="1"].pd-open:not([data-pocket-split="1"]):not([data-pocket-cell="1"]) [data-mobile-nav="frame"],
html[data-pocket-desktop="1"].pd-open:not([data-pocket-split="1"]):not([data-pocket-cell="1"]) *:has(> [data-shell-overlay]){padding-left:calc(var(--dsh-rail-w,70px) + var(--pd-w))!important}
/* 格里的底栏贴格底，不占整窗宽。 */
html[data-pocket-split="1"] #__pocket_footbar,html[data-pocket-cell="1"] #__pocket_footbar{left:0!important;height:34px!important}
html[data-pocket-split="1"] .dsh-drawer-footbar-row,html[data-pocket-cell="1"] .dsh-drawer-footbar-row{height:100%!important}
html[data-pocket-desktop="1"] #__pocket_drawer.dsh-drawer-root{transform:translateX(-100%)}
html[data-pocket-desktop="1"] #__pocket_drawer.dsh-drawer-root.is-open{transform:none}
#__pocket_footbar .dsh-drawer-footbar-row{pointer-events:auto}
html[data-pocket-desktop="1"] #__pocket_bar .pbc{display:none!important}
/* 共享 CSS 顶端让位给桌面顶棚：远程页没有本地页那一圈 Web 壳。 */
#__pocket_drawer.dsh-drawer-root{--dsh-drawer-width:var(--pd-w)}
/* 圆角属于中间那块 DSH 视窗，不属于抽屉。抽屉贴着屏幕左缘，直角才不会把屏幕
   边缘切出一条缝；拉开后要圆的是视窗靠抽屉那一侧的左上 / 左下两个角。
   做法是在抽屉右缘外侧挂两枚角楔（18px 方块抠掉贴视窗那侧的四分之一圆，
   圆外那点面积涂成抽屉底色），它们随抽屉一起移动，于是视窗在圆内、
   角楔在圆外，看上去就是视窗被切了角。
   角楔贴在抽屉外面（right:-18px），所以抽屉那条规则不能有 overflow:hidden。 */
#__pocket_drawer::before,#__pocket_drawer::after{content:'';position:absolute;right:-18px;width:18px;height:18px;display:none;pointer-events:none}
html.pd-open #__pocket_drawer::before,html.pd-open #__pocket_drawer::after,
html.pd-dock #__pocket_drawer::before,html.pd-dock #__pocket_drawer::after{display:block}
#__pocket_drawer::before{top:0;background:radial-gradient(circle at 100% 100%,transparent 17.5px,var(--bar-solid) 18px)}
#__pocket_drawer::after{bottom:0;background:radial-gradient(circle at 100% 0,transparent 17.5px,var(--bar-solid) 18px)}
html.pd-open #__pocket_drawer{transform:none}
/* 推送位移落在 body 的顶层子节点上（DSH 的页面骨架就是 body 下的那一个根）。 */
body > *{transition:transform .2s ease}
html.pd-open body > *{transform:translateX(var(--pd-w))}
/* 顶栏/底栏是 fixed 的，不跟 body 走；宽度同时收窄，否则右侧那半截
   （线路状态、右栏键）被推出屏幕外，既看不见也点不到。 */
html.pd-open #__pocket_bar,html.pd-open #__pocket_top{width:calc(100% - var(--pd-w));transition:transform .2s ease,width .2s ease;transform:translateX(var(--pd-w))}
/* 抽屉打开时页面本身不再左右滑，避免 iOS 上跟手势抢（DSH 的横向滚动容器不受影响） */
html.pd-open,html.pd-open body{overflow-x:hidden}
/* ---------- 横屏：抽屉停在左边，正文收窄让位，不做推送位移 ---------- */
/* 横屏要的是电脑版布局，抽屉就等于电脑端那条左栏，进去就展开。
   这里不能沿用推送位移：横屏的布局视口是 1280 CSS px，把正文整体右移一抽屉
   等于四分之一页面被顶到屏幕外，右栏那颗键也跟着点不到。
   改成「外框不动、给自己加一条左内边距」：页面骨架（frame）把内容排到自己右边，
   宽度仍按 100vw - 右栏 算，所以右缘不会被挤出去，视窗窄了但整条都在屏幕里。 */
html.pd-dock #__pocket_drawer{transform:none}
html.pd-dock body > *{transform:none!important}
/* 页面骨架＝AppFrame：它是 [data-shell-overlay] 的父节点（桌面布局下也在），
   用 :has() 认它比认 `data-mobile-nav="frame"`（只在手机布局挂）可靠 —— 两条都写上，
   同一个元素命中两次也只加一次内边距。 */
html.pd-dock [data-mobile-nav="frame"]{box-sizing:border-box!important;padding-left:var(--pd-w)!important;transition:padding-left .2s ease}
html.pd-dock *:has(> [data-shell-overlay]){box-sizing:border-box!important;padding-left:var(--pd-w)!important;transition:padding-left .2s ease}
/* 抽屉本体已经吃过一次安全区，这里只补到「顶栏标题所在的高度」：多补一截就是那条空白 */
.pd-body{flex:1 1 auto;min-height:0;overflow-y:auto;scrollbar-width:none;-ms-overflow-style:none;padding:0 0 12px}
/* 抽屉里的滚动条永久不显示：手机上它只是一条灰色细线，挡不挡事都碍眼（用户明确要求） */
#__pocket_drawer .pd-body::-webkit-scrollbar{width:0;height:0;display:none}
.pd-m{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:4px 14px 4px}
.pd-m .mt{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:600 13.5px/1.3 var(--pd-serif)}
/* 线路延迟占满整行、两条各一行：标签贴左、数值贴右，形成两列，扫读时不用来回找 */
/* 机器图标（远程页抽屉）：与本地页同一套形状，mask + currentColor 跟随深浅主题 */
.pd-m .pf{width:14px;height:14px;flex:0 0 auto;background:currentColor;color:var(--bar-dim);
  -webkit-mask-repeat:no-repeat;mask-repeat:no-repeat;-webkit-mask-position:center;mask-position:center;
  -webkit-mask-size:contain;mask-size:contain}
.pd-m .pf.mac{-webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='black' d='M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701'/%3E%3C/svg%3E");mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='black' d='M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701'/%3E%3C/svg%3E")}
.pd-m .pf.win{-webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='black' d='M0 3.449L9.75 2.1v9.451H0m10.949-9.602L24 0v11.4H10.949M0 12.6h9.75v9.451L0 20.699M10.949 12.6H24V24l-12.9-1.801'/%3E%3C/svg%3E");mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='black' d='M0 3.449L9.75 2.1v9.451H0m10.949-9.602L24 0v11.4H10.949M0 12.6h9.75v9.451L0 20.699M10.949 12.6H24V24l-12.9-1.801'/%3E%3C/svg%3E")}
.pd-m .pf.linux,.pd-m .pf.unknown{border:1.3px solid currentColor;border-radius:2px;height:10px;background:none}
.pd-m .mm{flex:0 0 auto;margin-left:auto;display:inline-flex;align-items:baseline;gap:5px;justify-content:flex-end;font:10px/1.15 var(--pd-mono);color:var(--bar-dim);white-space:nowrap}
.pd-m .ln{display:inline-flex;align-items:baseline;gap:4px}
.pd-m .ln .k{flex:0 0 auto;line-height:1}
.pd-m .ln .v{flex:0 0 auto;font-variant-numeric:tabular-nums;text-align:right}
/* 只显示当前这条线的读数：内网/中转/Tailcat 各一色，不通与切换中退回灰 */
.pd-m .ln.lan .k{color:var(--bar-lan)}
.pd-m .ln.relay .k{color:var(--bar-relay)}
.pd-m .ln.tailcat .k{color:var(--bar-tailcat)}
.pd-m .ln.off .k,.pd-m .ln.off .v{color:var(--bar-off)}
.pd-m .ln.switching .k{color:var(--bar-dim)}
.pd-m .ln.switching .v{color:var(--bar-dim);opacity:.9}
/* 一台电脑一组：组之间一条细线，工作区与会话缩进，层级一眼可读。 */
.pd-g{border-bottom:1px solid var(--bar-line);padding-bottom:4px}
.pd-g:last-child{border-bottom:0}
.pd-g .pd-ws{padding-left:20px}
.pd-ws{display:flex;align-items:center;gap:8px;margin:8px 0 2px;padding:0 14px 0 12px;font:500 12.5px/1.5 inherit;color:var(--bar-dim);white-space:nowrap}
.pd-ws .name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
.pd-ws .n{flex:0 0 auto;font:11px/1.5 var(--pd-mono);color:var(--bar-dim)}
/* 工作区（项目）行可折叠：一台电脑下十几个项目时，摊开一屏装不下。
   状态存在 sessionStorage（见 render 里的 FOLD），点一下就地展开，不重开抽屉。 */
.pd-ws{cursor:pointer;-webkit-tap-highlight-color:transparent}
.pd-ws:active{background:var(--bar-current)}
.pd-ws .car{flex:0 0 auto;width:6px;height:6px;margin-right:1px;border-right:1.6px solid currentColor;border-bottom:1.6px solid currentColor;transform:rotate(45deg);opacity:.7;transition:transform .12s ease}
.pd-ws.fold .car{transform:rotate(-45deg)}
/* 折叠态整块隐藏会话容器：不再靠跳过建行，折叠切换只切 class，不整表重建 */
.pd-sess.fold{display:none}
.pd-s{display:flex;align-items:center;gap:8px;width:100%;border:0;background:none;text-align:left;padding:5px 14px 5px 28px;color:var(--bar-dim);font:13px/1.5 inherit;cursor:pointer;-webkit-tap-highlight-color:transparent}
.pd-s:active{background:var(--bar-current)}
/* 前导状态点：空闲空心、进行中实心主题色——和本地页同一套表达。
   类名带 s 前缀：`.dot` 也是宿主在用的类名，同名规则后到者赢，
   真机上这个点被压成了圆角方块。抽屉脚本再内联一份圆角兜底。 */
.pd-s .sdot{flex:0 0 auto;width:8px;height:8px;border-radius:50%;border:1.6px solid var(--bar-dim)}
.pd-s.running .sdot{border-color:var(--bar-clay);background:var(--bar-clay)}
/* 当前打开的那条会话：一层看得见的底色 + 主题色标题，和「进行中」的实心点区分开 */
.pd-s.cur{background:var(--bar-wash)}
.pd-s.cur .t{color:var(--bar-clay)}
/* 标题与缩写模型标签同一行：标题占满剩余宽度并省略，模型标签贴右、不压不折 */
.pd-s .body{flex:1 1 auto;min-width:0;display:flex;flex-direction:row;align-items:center;gap:6px}
.pd-s .t{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--bar-ink);font-size:13px}
/* 模型标签：品牌 mark 12px + 缩写名，整行不折 */
.pd-s .model{display:flex;align-items:center;gap:5px;flex:0 0 auto;max-width:46%;font:10.5px/1.3 var(--pd-mono);color:var(--bar-dim);white-space:nowrap}
.pd-s .mk{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;width:12px;height:12px;font:600 9px/1 var(--pd-mono)}
.pd-s .mk svg{display:block;width:12px;height:12px}
.pd-s .mname{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pd-empty{padding:18px 14px;color:var(--bar-dim);font-size:12.5px}
/* 离线横幅：机器行下方的灰字中性淡底条，说明「现在连不上、下面是上次缓存」。 */
.pd-err{margin:2px 14px 4px;padding:5px 9px;border-radius:7px;color:var(--bar-dim);background:var(--bar-current);font-size:12px;line-height:1.5;overflow-wrap:anywhere}
        /* 离线回填的列表：压暗成「上次读到的」，不和当前状态混为一谈。 */
        .pd-g.stale .pd-ws,.pd-g.stale .pd-sess{opacity:.55}
/* 电脑列表：一行一台，当前那台用陶土色名字 + 线路圆点标色 */
a.pd-m{color:inherit;text-decoration:none}
.pd-m:active{background:var(--bar-current)}
.pd-m.cur .mt{color:var(--bar-clay)}
.pd-m .dot.off{background:var(--bar-off)}
/* 抽屉底部两个入口固定贴底：会话列表再长也挤不走 */
.pd-foot-ver{flex:0 0 auto;display:inline-flex;align-items:center;padding:0 6px;color:var(--bar-dim);font:12px/1.2 var(--pd-mono);text-decoration:none;font-variant-numeric:tabular-nums;border:0;background:none;-webkit-appearance:none;appearance:none;cursor:pointer;-webkit-tap-highlight-color:transparent}
.pd-foot-ver:active{color:var(--bar-clay)}
/* 检查结论就地写在版本号上：主题色说明「已经查过了」，4 秒后自己换回去 */
.pd-foot-ver.ok{color:var(--bar-clay);font-family:inherit}
.pd-foot{display:flex;align-items:center;gap:2px;height:calc(40px + env(safe-area-inset-bottom,0px));box-sizing:border-box;padding:0 12px;border-top:1px solid var(--bar-line)}
.pd-foot-ver{margin-right:auto}
.pd-foot-btn{width:38px;height:38px;display:flex;align-items:center;justify-content:center;border:0;background:none;padding:0;margin:0;-webkit-appearance:none;appearance:none;font:inherit;border-radius:10px;color:var(--bar-ink);text-decoration:none;-webkit-tap-highlight-color:transparent}
.pd-foot-btn svg{width:19px;height:19px}
.pd-foot-btn:active{color:var(--bar-clay)}
/* 更新弹层：画在远程页自己的 DOM 里，所以不需要 Tauri 的窗口/对话框能力 */
.pd-sheet{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(0,0,0,.36)}
.pd-sheet-card{width:100%;max-width:400px;box-sizing:border-box;padding:18px 18px 12px;border-radius:16px;background:var(--bar-solid);color:var(--bar-ink);border:1px solid var(--bar-line);font:13px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
.pd-sheet-title{font:600 16px/1.4 var(--pd-serif)}
.pd-sheet-ver{color:var(--bar-dim);font-size:13px;margin-top:6px}
.pd-sheet-notes{color:var(--bar-ink2,var(--bar-ink));font-size:13px;white-space:pre-wrap;max-height:36vh;overflow-y:auto;margin-top:12px}
.pd-sheet-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-top:14px}
.pd-sheet-go{flex:0 0 auto;padding:9px 16px;border:0;border-radius:9px;background:var(--bar-clay);color:#fff;font:600 14px/1.2 inherit;cursor:pointer}
.pd-sheet-later{flex:0 0 auto;padding:9px 12px;border:0;background:none;color:var(--bar-ink2,var(--bar-dim));font:14px/1.2 inherit;cursor:pointer}
.pd-sheet-hint{flex:1 1 auto;color:var(--bar-off);font-size:12.5px;text-align:left}
/* 顶栏只在「一整屏看一台机器」时出现：分屏格子、手机横屏、桌面窗口都让位给内容。 */
html[data-pocket-split="1"] #__pocket_top,html[data-pocket-land="1"] #__pocket_top,html[data-pocket-desktop="1"] #__pocket_top{display:none!important}
html[data-pocket-split="1"] body,html[data-pocket-land="1"] body,html[data-pocket-desktop="1"] body{padding-top:0!important}
html[data-pocket-split="1"] #__pocket_bar #__pocket_drawer_btn{display:none!important}

/* ---------- 右侧栏：积分（向左滑拉开、向右滑关闭，跟手，推送式） ---------- */
/* 宽度只在这里写一次：面板宽、跟手位移的距离、正文让开多少，全按它算。
   与左抽屉的 min(80vw,320px) 同口径 —— 两边推开之后剩下的那条缝一样宽。 */
html{--pd-rw:min(80vw,320px)}
/* 遮罩只负责接「点一下就关」，跟左侧抽屉一样不压暗：
   暗色遮罩会把用户刚看的位置盖掉，也让人误以为被弹窗占了。 */
#__pocket_cmask{position:fixed;inset:0;z-index:2147483646;display:none;background:none}
#__pocket_cmask.open{display:block}
/* 面板贴屏幕右缘铺满全高：圆的是左上 / 左下两个角，右缘不动。
   上下留白一律 0：这个面板画在 WebView 的视口里，而 WebView 已经被
   MainActivity.applyBarsPadding 让出了系统栏（topMargin / bottomMargin），
   视口顶端就在状态栏下沿。再叠一次 inset 或 env(safe-area-inset-*) 都是重复计算，
   真机上表现为面板顶上平白空出一大块（用户截图里那块 200 多 px 的空白）。 */
#__pocket_credits{position:fixed;top:0;right:0;bottom:0;z-index:2147483647;width:var(--pd-rw);display:flex;flex-direction:column;box-sizing:border-box;background:var(--bar-solid);border-left:1px solid var(--bar-line);overflow:hidden;color:var(--bar-ink);transform:translateX(100%);transition:transform .2s ease;padding:0;font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
#__pocket_credits.open{transform:none}
/* ---------- 推送：正文整体让开一栏，与左侧抽屉同一套 ---------- */
/* 位移量只定义一次。跟手拖动时 JS 改同一个变量，松手撤掉内联值就回到终态。
   位移落在 body 的顶层子节点上：DSH 的页面骨架就是 body 下那一个根。
   面板自己挂在 documentElement 上，所以不会被自己推走。 */
html.pd-rdraw{--pd-rslide:calc(-1 * var(--pd-rw))}
html.pd-rdraw body > *{transform:translateX(var(--pd-rslide))}
/* 顶底栏是 fixed 的，不跟 body 走，要单独位移；宽度一起收窄，
   否则被推出屏幕的那半截（线路状态、右栏键）既看不见也点不到。 */
html.pd-rdraw #__pocket_bar,html.pd-rdraw #__pocket_top{width:calc(100% - var(--pd-rw));transition:transform .2s ease,width .2s ease;transform:translateX(var(--pd-rslide))}
/* 跟手时不要那 0.2s 的补间，否则手指和面板之间会拖出一条缝 */
html.pd-rdrag body > *,html.pd-rdrag #__pocket_bar,html.pd-rdrag #__pocket_top{transition:none}
html.pd-rdraw,html.pd-rdraw body{overflow-x:hidden}
/* 原生壳自己画右抽屉时，页面里这一份连同遮罩一起藏掉。不删节点：桌面端、
   以及还没装新壳的旧版本仍然靠它们，删了会在那些场合变成「点了没反应」。 */
html.pd-ncred #__pocket_credits,html.pd-ncred #__pocket_cmask{display:none!important}
/* B 版双章节：每章一道陶土短线 + 标题行（标题/时间/计数），两块同级，中间一条淡线。 */
#__pocket_artifacts{padding:0}
.pr-sec{padding:16px 0 10px}
.pr-sec + .pr-sec{margin-top:10px;border-top:1px solid var(--bar-line)}
.pr-dash{width:22px;height:2px;background:var(--bar-clay);margin-bottom:10px}
.pr-srow{display:flex;align-items:baseline}
.pr-stitle{font:600 15px/1.3 var(--pd-sans);color:var(--bar-ink)}
.pr-time{font:10px/1 var(--pd-mono);color:var(--bar-dim);font-variant-numeric:tabular-nums;margin-left:8px}
.pr-cnt{margin-left:auto;font:10px/1 var(--pd-mono);color:var(--bar-dim);font-variant-numeric:tabular-nums}
/* OpenCode Go 三窗口额度：读积分快照的 goQuota，缺字段整节隐藏。 */
.pr-go-rings{display:flex;gap:10px;padding:2px 0 4px}
.pr-go-item{flex:1 1 0;min-width:0;text-align:center}
.pr-go-ring{--go-tone:var(--bar-clay);position:relative;width:56px;height:56px;margin:0 auto 6px;border-radius:50%;background:conic-gradient(var(--go-tone) calc(var(--p,0) * 1%), var(--bar-line) 0)}
.pr-go-ring[data-level="high"]{--go-tone:var(--bar-wan)}
.pr-go-ring[data-level="limited"]{--go-tone:var(--bar-off)}
.pr-go-ring::before{content:"";position:absolute;inset:6px;border-radius:50%;background:var(--bar-solid)}
.pr-go-num{position:relative;z-index:1;display:inline-block;margin-top:14px;font:600 13px/1 var(--pd-sans);color:var(--bar-ink);font-variant-numeric:tabular-nums}
.pr-go-label{font:500 11px/1.4 var(--pd-sans);color:var(--bar-ink)}
.pr-go-reset{font:10px/1.3 var(--pd-mono);color:var(--bar-dim);font-variant-numeric:tabular-nums}
.pr-go-alert{margin-top:6px;padding:5px 7px;border-radius:5px;font:10px/1.4 var(--pd-sans);color:var(--bar-off);background:color-mix(in srgb, var(--bar-off) 12%, transparent)}

#__pocket_artifacts .pa-row{display:flex;align-items:baseline;gap:6px;padding:6px 0;border-top:1px solid var(--bar-line)}
/* 文件名是可点下载链接：点一下浏览器按 content-disposition 存到系统下载目录。 */
#__pocket_artifacts .pa-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:12.5px/1.3 var(--pd-sans);color:var(--bar-clay);text-decoration:none;-webkit-tap-highlight-color:transparent}
#__pocket_artifacts .pa-name:active{text-decoration:underline}
#__pocket_artifacts .pa-meta{flex:0 0 auto;font:9.5px/1.2 var(--pd-mono);color:var(--bar-dim)}
#__pocket_artifacts .pa-empty{font:11.5px/1.4 var(--pd-sans);color:var(--bar-dim);padding:2px 0}
/* 面板自己的滚动区：滚动条永久不显示，只剩内容在滚 */
.pr-body{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:2px 12px 12px;scrollbar-width:none;-ms-overflow-style:none}
.pr-body::-webkit-scrollbar{width:0;height:0;display:none}
.pr-sum{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;padding:2px 0 12px;border-bottom:1px solid var(--bar-line)}
.pr-cell{display:flex;flex-direction:column;gap:3px;min-width:0}
.pr-cell .k{font:10.5px/1.2 var(--pd-sans);color:var(--bar-dim)}
.pr-cell .v{font:600 17px/1.1 var(--pd-mono);font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pr-g{padding:10px 0 0}
.pr-gh{display:flex;align-items:baseline;gap:6px;padding:0 0 2px}
.pr-gh .n{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:10.5px/1.3 var(--pd-sans);letter-spacing:.06em;color:var(--bar-dim)}
.pr-gh .v{flex:0 0 auto;font:600 11.5px/1 var(--pd-mono);color:var(--bar-dim);font-variant-numeric:tabular-nums}
.pr-a{display:flex;align-items:center;gap:6px;padding:7px 0;border-top:1px solid var(--bar-line)}
.pr-a .dot{flex:0 0 auto;width:6px;height:6px;border-radius:50%;background:var(--bar-line)}
.pr-a.cur .dot{background:var(--bar-clay)}
.pr-a .n{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:12.5px/1.3 var(--pd-sans)}
.pr-a .lim{flex:0 0 auto;max-width:64px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:9.5px/1 var(--pd-mono);color:var(--bar-wan)}
.pr-a .ex{flex:0 0 auto;font:9.5px/1.1 var(--pd-mono);color:var(--bar-clay)}
.pr-a .v{flex:0 0 auto;min-width:46px;text-align:right;font:600 13px/1 var(--pd-mono);font-variant-numeric:tabular-nums}
.pr-empty{padding:20px 0 0;color:var(--bar-dim);font:12.5px/1.65 var(--pd-sans)}
.pr-note{padding:6px 0 0;color:var(--bar-dim);font:11.5px/1.5 var(--pd-sans)}
"#;

/// 远程页抽屉的脚本：注入到 DSH 页面里，直接操作 DOM。
/// 会话数据只走同源 `/__dsh-pocket/sessions`，不跨站、不再带 token。
const REMOTE_FACADE_JS: &str = r#"
// ---------- 远程页 App 立面：工作区抽屉（共享资产 mount） ----------
// 渲染真源是 app/src/drawer/drawer.js（window.DshDrawer）。这里只实现远程 adapter：
// 取数、跳转、主题、导航等宿主能力留在壳里，共享 JS 只画壳给的数据。
(function () {
  // 桌面单屏：竖条、工作区抽屉、底栏都在本地固定壳里，远程页只占会话区。
  // 这里不 mount 自己的壳；只暴露两个全局钩子给本地底栏调 DSH 侧栏。
  // 分屏 / 全览格例外：每格要自己的抽屉与底栏，照常往下 mount。
  var DESKTOP_SHELL = document.documentElement.getAttribute('data-pocket-desktop') === '1';
  var IN_GRID = __GRID__;
  if (DESKTOP_SHELL) {
    window.__pocketToggleSidebar = function () {
      var b = document.getElementById('__pocket_menu');
      if (b && typeof b.click === 'function') { b.click(); return true; }
      return false;
    };
    window.__pocketToggleRightbar = function () {
      var b = document.getElementById('__pocket_right');
      if (b && typeof b.click === 'function') { b.click(); return true; }
      return false;
    };
    // 单屏格：壳在本地页，这里停。分屏/全览格：每格要有自己的抽屉与底栏，往下 mount。
    if (!IN_GRID) return;
  }

  var existing = document.getElementById('__pocket_drawer');
  // 幂等：已经 mount 过就别重复建。但「根存在却没 mount」是常见状态
  // （INJECT_JS 先建过根 / 上次 mount 抛错），这时必须继续往下走复用它，
  // 否则竖条和底栏永远不会渲染，用户看到「工具条完全没反应」。
  if (existing && existing.__dshMounted) return;

  var mask = document.createElement('div');
  mask.id = '__pocket_mask';
  document.documentElement.appendChild(mask);
  // 桌面端不挂「点外面关」的透明命中层：点 DSH 视窗不该收抽屉。
  var DESKTOP_NO_MASK = document.documentElement.getAttribute('data-pocket-desktop') === '1';

  var drawer = existing || document.createElement('aside');
  if (!existing) {
    drawer.id = '__pocket_drawer';
    drawer.setAttribute('aria-label', __pocketT('工作区'));
    drawer.setAttribute('aria-hidden', 'true');
    document.documentElement.appendChild(drawer);
  }

  // 两份数据都由壳注入：LINKS = 机器表（名字/地址/状态），SNAPSHOT = 多机聚合会话。
  var LINKS = __LINKS__;
  var SNAPSHOT = __SESSIONS__;
  var VERSION = '__APP_VERSION__';
  var APP_UPDATE = __APP_UPDATE__;

  // 折叠键留在 adapter：远程页存 sessionStorage，与本地页 localStorage 同语义。
  var folded = (function () {
    try {
      var list = JSON.parse(sessionStorage.getItem('pd-ws-fold') || '[]') || [];
      var map = {};
      for (var i = 0; i < list.length; i++) map[list[i]] = true;
      return map;
    } catch (e) { return {}; }
  })();
  function saveFold() {
    try {
      var list = [];
      for (var k in folded) if (folded[k]) list.push(k);
      sessionStorage.setItem('pd-ws-fold', JSON.stringify(list));
    } catch (e) {}
  }

  var statusMap = {};
  for (var li = 0; li < LINKS.length; li++) {
    var l = LINKS[li] || {};
    var lan = Number(l.lanMs) || 0;
    var wan = Number(l.wanMs) || 0;
    statusMap[l.id] = {
      channel: lan > 0 ? 'lan' : (wan > 0 ? 'wan' : ''),
      ms: lan > 0 ? lan : wan,
      lineLabel: lan > 0 ? __pocketT('内网') : (wan > 0 ? __pocketT('公网') : ''),
      switching: false,
      online: l.online !== false
    };
  }

  function currentId() { return pocketCurrentSession(); }
  function findLink(id) {
    for (var i = 0; i < LINKS.length; i++) if (LINKS[i].id === id) return LINKS[i];
    return null;
  }
  function otherHref(m, sid) {
    if (!m || !m.href) return '';
    if (m.href.indexOf('dshpocket://') === 0) return m.href + '&session=' + encodeURIComponent(sid);
    if (m.href.indexOf('pocket_server=') >= 0) return m.href + '&pocket_session=' + encodeURIComponent(sid);
    return m.href;
  }
  function coverForSwitch(name) {
    try {
      var c = document.getElementById('__pocket_jump');
      if (!c) {
        c = document.createElement('div');
        c.id = '__pocket_jump';
        c.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:flex;'
          + 'align-items:center;justify-content:center;text-align:center;padding:24px;'
          + 'box-sizing:border-box;background:var(--bar-solid,#f0eee6);color:var(--bar-ink,#333);'
          + 'font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif';
        document.documentElement.appendChild(c);
        // 页面被切走（壳换了 webview）时立刻收掉遮罩，不等超时。
        document.addEventListener('visibilitychange', function () {
          if (document.hidden) c.style.display = 'none';
        });
      }
      c.textContent = __pocketT('正在切到「{name}」…', { name: name || __pocketT('另一台电脑') });
      c.style.display = 'flex';
      // 跨机切换由壳拦截 dshpocket:// 导航、只换 webview，当前文档不会被替换，
      // 所以遮罩必须自己撤——否则连点两次就永远停在「正在切到…」。
      if (window.__pocketJumpTimer) clearTimeout(window.__pocketJumpTimer);
      window.__pocketJumpTimer = setTimeout(function () {
        try { c.style.display = 'none'; } catch (e) {}
      }, 3000);
    } catch (e) {}
  }
  function openSession(serverId, sid) {
    if (!sid) return;
    var m = findLink(serverId);
    if (!m || m.cur) {
      try {
        if (typeof window.__dshPocketOpenSession === 'function') { window.__dshPocketOpenSession(sid); return; }
      } catch (e) {}
      var rows = document.querySelectorAll('[data-session-id]');
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].getAttribute('data-session-id') === sid) { rows[i].click(); return; }
      }
      return;
    }
    var href = otherHref(m, sid);
    if (href) { coverForSwitch(m.name); location.href = href; }
  }

  // 更新弹窗用的小助手：旧 facade 重构时删掉了 text()，但 showUpdate 还在调，
  // 结果点了版本号就抛「text is not defined」，后续事件绑定全部中断。
  function text(tag, cls, value) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (value != null) n.textContent = String(value);
    return n;
  }

  // 更新清单的读取/弹窗在下方（cmpVersion / showUpdate / checkUpdate），adapter 转发过去。
  // UPDATE 常量在 facade 重构时被移除，但更新弹窗还在读；
  // 直接改用注入占位符，避免每次调用都抛「UPDATE is not defined」。
  var UPDATE = __UPDATE_INFO__;
  function updateInfo() { return window.__pocketUpdate || UPDATE; }

  // 远程 adapter：25 个方法与 drawer-core README 对齐。共享 JS 只认这一个接口。
  var drawerHost = {
    getData: function () { return SNAPSHOT; },
    getMachines: function () {
      return LINKS.map(function (m) { return { id: m.id, name: m.name }; });
    },
    getStatus: function () { return statusMap; },
    getCurrentSessionId: currentId,
    getCollapsed: function (key) { return !!folded[key]; },
    setCollapsed: function (key, value) { if (value) folded[key] = true; else delete folded[key]; saveFold(); },
    setData: function (next) { SNAPSHOT = next; },
    refreshSessions: function () { loadSessions(); },
    openSession: openSession,
    openSettings: function () { location.href = '__APP_SETTINGS__'; },
    openUpdate: function () { checkUpdate(); },
    setTheme: function () {},
    chooseColor: function () {},
    setDrawerOpen: function (open) { tellNative(open); },
    setSingleWindow: function () { location.href = 'dshpocket://layout?mode=single'; },
    splitScreen: function () { location.href = 'dshpocket://layout?mode=split'; },
    overview: function () { location.href = 'dshpocket://layout?mode=overview'; },
    getVersion: function () { return VERSION; },
    getInitialOpen: function () { return true; },
    toggleSidebar: function () {
      var t = document.querySelector('[data-mobile-nav="toggle"]');
      if (t) t.click();
    },
    toggleRightbar: function () { toggleRight(); },
    toggleOrientation: function () {
      if (window.PocketOrientation && typeof window.PocketOrientation.toggle === 'function') {
        window.PocketOrientation.toggle();
      }
    },
    newSession: function (serverId, workspaceId) {
      location.href = 'dshpocket://new-session?server=' + encodeURIComponent(serverId || '')
        + '&workspace=' + encodeURIComponent(workspaceId || '');
    },
    archiveSession: function (serverId, sid) {
      try {
        if (window.PocketUI && typeof window.PocketUI.archiveSession === 'function') {
          window.PocketUI.archiveSession(serverId, sid);
        }
      } catch (e) {}
    },
    markActioned: function (sid) {
      try {
        if (window.PocketUI && typeof window.PocketUI.noteSession === 'function') window.PocketUI.noteSession(sid);
      } catch (e) {}
    },
    showToast: function (text) {
      try {
        var t = document.createElement('div');
        t.textContent = text;
        t.style.cssText = 'position:fixed;left:50%;bottom:60px;transform:translateX(-50%);z-index:2147483647;'
          + 'padding:8px 14px;border-radius:8px;background:var(--bar-solid,#f0eee6);color:var(--bar-ink,#333);font:13px/1.4 sans-serif';
        document.documentElement.appendChild(t);
        setTimeout(function () { t.remove(); }, 3000);
      } catch (e) {}
    },
    handleGoalAction: function (action) {
      try {
        if (window.PocketUI && typeof window.PocketUI.goalAction === 'function') window.PocketUI.goalAction(action);
      } catch (e) {}
    },
    setPanelOpen: function (open) { setPanel(open); },
    showHeartbeat: function (serverId) {
      // 诊断面板在远程页里没有原生桥：先用 toast 报出机器与线路，不抛错。
      var m = findLink(serverId);
      var target = m ? m.name : (serverId || __pocketT('这台电脑'));
      var detail = m ? __pocketT('内网 {lanMs}ms · 公网 {wanMs}ms', { lanMs: Number(m.lanMs) || 0, wanMs: Number(m.wanMs) || 0 }) : '';
      drawerHost.showToast(__pocketT('{name} 线路诊断\n{detail}', { name: target, detail: detail }));
    },
    openAgentSession: function (parentSessionId, agentId) {
      // 子代理在本仓也是一条会话，按 openSession 那条 dshpocket:// 机制下钻。
      if (agentId) openSession('', agentId);
      else if (parentSessionId) openSession('', parentSessionId);
    }
  };

  // 共享抽屉 mount：根节点用旧 id（保持外部契约），渲染与开合全交给 window.DshDrawer。
  var drawerApi = window.DshDrawer;
  if (drawerApi && drawerApi.mount) {
    try {
      drawerApi.mount(drawerHost, drawer);
      drawer.__dshMounted = true;
    } catch (e) {
      // mount 中途抛错会让竖条/底栏一个都不渲染，用户看到「工具条完全没反应」。
      // 用最小 adapter 再挂一次：哪怕功能不全，壳也必须可见可点。
      console.warn('[pocket] 共享抽屉 mount 失败，降级重挂', e);
      var minimal = {
        getData: function () { return SNAPSHOT; }, getStatus: function () { return statusMap; },
        getCurrentSessionId: function () { return ''; }, getCollapsed: function () { return false; },
        setCollapsed: function () {}, getBrandMarks: function () { return BRANDS; },
        getVersion: function () { return VERSION; }, getInitialOpen: function () { return true; },
        openSettings: function () { location.href = '__APP_SETTINGS__'; },
        setTheme: function () {}, chooseColor: function () {}, openUpdate: function () {},
        setSingleWindow: function () {}, splitScreen: function () {}, overview: function () {},
        refreshSessions: function () { loadSessions(); }, openSession: openSession
      };
      try { drawerApi.mount(minimal, drawer); } catch (e2) { console.warn('[pocket] 降级挂载也失败', e2); }
    }
    // 线路读数只在注入那一刻烘入，后续没有实时事件；只在初次 mount 后推一次，
    // 签名变化由 drawer.js 的 updateStatus 自己拦，不在每次 update 时重复推。
    if (drawerApi.updateStatus) drawerApi.updateStatus(statusMap);
  }

  // 壳在快照变化时写 window.__pocketSessions：setter 收住并交给共享抽屉更新。
  Object.defineProperty(window, '__pocketSessions', {
    set: function (next) {
      if (!next) return;
      SNAPSHOT = next;
      if (drawerApi) drawerApi.update(SNAPSHOT);
    },
    configurable: true
  });

  // 刷新只重取当前这台（同源），只合并会话字段，保留壳的 id/online。
  function loadSessions() {
    var curId = '';
    for (var i = 0; i < LINKS.length; i++) if (LINKS[i].cur) curId = LINKS[i].id;
    if (!curId) return;
    try {
      fetch('/__dsh-pocket/sessions', { cache: 'no-store', headers: { accept: 'application/json' } })
        .then(function (res) { return res.ok ? res.json() : null; })
        .then(function (data) {
          if (!data) return;
          var servers = (SNAPSHOT && SNAPSHOT.servers) || [];
          for (var i = 0; i < servers.length; i++) {
            if (servers[i].id === curId) {
              servers[i].workspaces = data.workspaces;
              if (data.host) servers[i].host = data.host;
              break;
            }
          }
          if (drawerApi) drawerApi.update(SNAPSHOT);
        })
        .catch(function () {});
    } catch (e) {}
  }

  // 浮窗开合（底栏胶囊入口）：共享 JS 调 adapter.setPanelOpen 时转给原生桥。
  function setPanel(open) {
    try {
      if (window.PocketUI && typeof window.PocketUI.setPanelOpen === 'function') {
        window.PocketUI.setPanelOpen(!!open);
      }
    } catch (e) {}
  }
  // 右侧栏快捷开关（底栏齿轮）：原生桥优先，无桥时点页面自己的按钮。
  function toggleRight() {
    try {
      if (window.PocketUI && typeof window.PocketUI.rightOpen === 'function') {
        if (document.documentElement.getAttribute('data-right-open') === '1') window.PocketUI.rightClose();
        else window.PocketUI.rightOpen();
        return;
      }
    } catch (e) {}
    var labels = rightbarOpen()
      ? [__pocketT('收起右侧边栏'), __pocketT('收起右侧栏')] : [__pocketT('打开右侧边栏'), __pocketT('展开右侧栏')];
    for (var i = 0; i < labels.length; i++) {
      var list = document.querySelectorAll('button[aria-label="' + labels[i] + '"]');
      for (var j = 0; j < list.length; j++) {
        if (list[j].getClientRects().length > 0) { list[j].click(); return; }
      }
    }
  }
  function rightbarOpen() {
    var panel = document.querySelector('[data-sidebar-right-panel]');
    if (panel && panel.hasAttribute('data-sidebar-right-open')) return true;
    var frame = document.querySelector('[data-mobile-nav="frame"]');
    if (frame && frame.hasAttribute('data-rightbar-fullscreen')) return true;
    var col = document.querySelector('[data-rightbar-col]');
    return !!(col && col.getBoundingClientRect().width > 4);
  }

  function tellNative(open) {
    try { if (window.PocketUI && window.PocketUI.setDrawerOpen) window.PocketUI.setDrawerOpen(open); } catch (e) {}
  }

  /** 横屏标记由壳的注入脚本打在 <html> 上，这里只读不重算方向。 */
  function isLand() {
    return document.documentElement.getAttribute('data-pocket-land') === '1';
  }

  /** 原生壳接管了这个页面：抽屉、位移、视口全由原生层负责，页面这套只留 DOM。 */
  function nativeShell() {
    return document.documentElement.getAttribute('data-pocket-native') === '1';
  }

  function openDrawer() {
    if (rOpen) closeRight();
    if (drawerApi) drawerApi.setOpen(true);
    drawer.setAttribute('aria-hidden', 'false');
    // 桌面恒竖屏，横屏停靠只给手机：共享抽屉的 .is-open 驱动显隐，
    // 桌面端不做推送位移（点 DSH 视窗不该收抽屉，也不该把正文推走）。
    if (isLand() && !nativeShell()) {
      document.documentElement.classList.add('pd-dock');
    } else {
      document.documentElement.classList.remove('pd-dock');
      if (!DESKTOP_NO_MASK) mask.classList.add('open');
    }
  }

  function closeDrawer() {
    if (drawerApi) drawerApi.setOpen(false);
    mask.classList.remove('open');
    document.documentElement.classList.remove('pd-dock');
    drawer.setAttribute('aria-hidden', 'true');
  }

  // 横屏进去就展开抽屉，转回竖屏就收起：用户不用先找那颗 ☰。
  // 只在方向真的变了时才动 —— 横屏里手动收起的抽屉不能因为一次 resize 又弹回来。
  var lastLand = isLand();
  function syncLandDock() {
    var on = isLand();
    if (on === lastLand) return;
    lastLand = on;
    if (on) openDrawer(); else closeDrawer();
  }
  // 只认壳打的那个标记：方向什么时候算变了由壳决定（转屏回调比这里晚 150ms 才跑，
  // 自己再读一次 matchMedia 只会跟它打架）。标记一动就同步，resize 只是兜底。
  if (window.MutationObserver) {
    new MutationObserver(syncLandDock).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-pocket-land']
    });
  }
  window.addEventListener('resize', syncLandDock);
  if (lastLand) openDrawer();

  // 原生侧调这两个（名字是壳与页面之间的契约，别改）：
  // 返回键关抽屉、左边缘那条透明接管条开抽屉——系统手势区里的触摸到不了页面。
  window.__pocketCloseDrawer = closeDrawer;
  window.__pocketOpenDrawer = openDrawer;

  var btn = document.getElementById('__pocket_drawer_btn');
  if (btn) btn.addEventListener('click', function (ev) {
    ev.preventDefault();
    if (isOpen) closeDrawer(); else openDrawer();
  });
  // 桌面端不挂遮罩的点击命中层（CSS 里也强制 display:none）：点 DSH 视窗不该收抽屉。
  if (!DESKTOP_NO_MASK) mask.addEventListener('click', closeDrawer);
  // ---------- 检查更新：就地出结论，不离开这一页 ----------
  // 版本号比较按点分段，避免 "0.3.9" > "0.3.10" 这种字符串比较的错。
  function cmpVersion(a, b) {
    var pa = String(a || '').split('.');
    var pb = String(b || '').split('.');
    for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
      var x = parseInt(pa[i] || '0', 10) || 0;
      var y = parseInt(pb[i] || '0', 10) || 0;
      if (x !== y) return x > y ? 1 : -1;
    }
    return 0;
  }

  function pickFile(info) {
    var files = info && info.files && typeof info.files === 'object' ? info.files : {};
    var want = /Android/i.test(navigator.userAgent) ? 'android'
      : /Win/i.test(navigator.userAgent) ? 'windows'
      : /Macintosh|Mac OS X/i.test(navigator.userAgent) ? 'macos' : '';
    return (want && files[want]) || null;
  }

  // 结论写在版本号原地（主题色），4 秒后换回版本号：用户点的就是它，答案也该在它身上。
  var verTimer = 0;
  function flashVer(msg) {
    var btn = drawer.querySelector('.pd-foot-ver');
    if (!btn) return;
    if (!btn.getAttribute('data-label')) btn.setAttribute('data-label', VERSION);
    btn.textContent = msg;
    btn.classList.add('ok');
    if (verTimer) clearTimeout(verTimer);
    verTimer = setTimeout(function () {
      verTimer = 0;
      btn.textContent = btn.getAttribute('data-label') || VERSION;
      btn.classList.remove('ok');
    }, 4000);
  }

  function showUpdate(info) {
    var old = document.getElementById('__pocket_update_sheet');
    if (old) old.remove();
    var file = pickFile(info);
    var sheet = text('div', 'pd-sheet');
    sheet.id = '__pocket_update_sheet';
    var card = text('div', 'pd-sheet-card');
    // 标题、版本行、按钮顺序都跟原生对话框（android/native/UpdateDialog.kt）同一套：
    // 两处各写一套，同一件事就会用两种样子问两遍。
    card.appendChild(text('div', 'pd-sheet-title', __pocketT('发现新版本')));
    card.appendChild(text('div', 'pd-sheet-ver', __pocketT('当前 {current} → 最新 {latest}', { current: VERSION, latest: String(info.version) })));
    card.appendChild(text('div', 'pd-sheet-notes', info.notes ? String(info.notes) : __pocketT('这次的更新清单里没有写变更说明。')));
    var row = text('div', 'pd-sheet-actions');
    var later = text('button', 'pd-sheet-later', __pocketT('稍后'));
    later.type = 'button';
    later.addEventListener('click', function () { sheet.remove(); });
    row.appendChild(later);
    if (file && file.url) {
      var go = text('button', 'pd-sheet-go', __pocketT('立即更新'));
      go.type = 'button';
      // 点了就地开始下载：手机端让壳直接起系统下载器（ACTION_VIEW）。
      // 早先是导航回本地页 ?pocket_view=update，结果跳一下又弹一个原生对话框——
      // 同一件事问两遍，样式和按钮顺序还不一样。
      go.addEventListener('click', function () {
        var url = String(file.url);
        try {
          if (window.PocketUI && window.PocketUI.update && window.PocketUI.update(url)) {
            sheet.remove();
            return;
          }
        } catch (e) {}
        // 桌面端（窗口就是完整浏览器）或没有原生桥：仍是直链，交给系统下载器。
        if (/^dshpocket:/.test(APP_UPDATE)) window.open(url, '_blank', 'noreferrer');
        else if (APP_UPDATE) window.location.href = APP_UPDATE;
        sheet.remove();
      });
      row.appendChild(go);
    } else {
      row.appendChild(text('div', 'pd-sheet-hint', __pocketT('清单里没有这一端的安装包')));
    }
    card.appendChild(row);
    sheet.appendChild(card);
    sheet.addEventListener('click', function (ev) { if (ev.target === sheet) sheet.remove(); });
    document.documentElement.appendChild(sheet);
  }

  // 手上这份清单可能已经旧了：壳每两分钟取一次，只在**结果变化时**才把它 eval 成
  // window.__pocketUpdate 补推过来（注入那一刻烘进去的 UPDATE 是个常量）。
  // 所以点版本号时先看手上这份；没有新版本就再等几秒——那几秒里补推常常刚好到，
  // 立刻说「已是最新」正是「刚发版却检查不到」的由来。
  var SHOWN_KEY = 'pd-update-shown';
  function newerInfo() {
    var info = updateInfo();
    if (!info || !info.version) return null;
    return cmpVersion(info.version, VERSION) > 0 ? info : null;
  }
  function markShown(version) {
    try { sessionStorage.setItem(SHOWN_KEY, String(version)); } catch (e) {}
  }

  // 打开 App 就该知道有新版本，而不是等人自己去点版本号：
  // 壳推来一份更新的清单后自动弹一次，同一版本只弹一次（会话里记住）。
  function autoNudge() {
    var hit = newerInfo();
    if (!hit) return;
    try { if (sessionStorage.getItem(SHOWN_KEY) === String(hit.version)) return; } catch (e) {}
    markShown(hit.version);
    showUpdate(hit);
  }
  setTimeout(autoNudge, 1500);
  setInterval(function () { if (!document.hidden) autoNudge(); }, 6000);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) setTimeout(autoNudge, 800);
  });

  var waitTimer = 0;
  function checkUpdate() {
    var now = newerInfo();
    if (now) { markShown(now.version); showUpdate(now); return; }
    flashVer(__pocketT('正在检查更新…'));
    if (waitTimer) clearTimeout(waitTimer);
    var waited = 0;
    var step = function () {
      var hit = newerInfo();
      if (hit) { waitTimer = 0; markShown(hit.version); showUpdate(hit); return; }
      waited += 700;
      if (waited >= 9000) { waitTimer = 0; flashVer(__pocketT('已是最新版本')); return; }
      waitTimer = setTimeout(step, 700);
    };
    waitTimer = setTimeout(step, 700);
  }

  // 整页是一张画布：左右两块面板各在画布一端，正文在中间。往右拉露出左侧抽屉、
  // 往左拉露出右侧栏，出哪块板由位移方向决定，不看手指落在屏幕哪一半。
  // 所以起手区是整屏，没有 clientX 门槛。落在可横滚元素里（代码块、表格）不起手，
  // 那是页面自己的手势。只有确认是横向时才 preventDefault；纵向滚动一律放行。
  var EDGE_PX = 32;
  // 两块板共用一套松手规则：面板宽度的 1/3。够过就补完，够不到就回弹到原状。
  // 按面板宽度算而不是视口宽度——同一段位移在宽屏上会突然变得好拉。
  var PANEL_SETTLE_RATIO = 1 / 3;
  var PANEL_LEFT = 'left';
  var PANEL_RIGHT = 'right';
  // 一次拖动只认一块板。以前左右各存一份拖动状态（touch / rtouch），互斥全靠人写 if，
  // 漏一条就是两块板一起动；现在只有这一个 drag，出哪块板在锁定横向那一刻定死。
  var drag = null;
  // 两块板各自露出多少像素。一块板只要露出一点，这一下手势就归它——半开的板不算
  // 「关着」，否则往回收的那一下会先被当成另一侧的开手势，看着就是两块板一起动。
  var shownLeft = 0;
  var shownRight = 0;
  // 拖动期把位移实时写进内联 transform：关掉 CSS 过渡，手指到哪抽屉到哪；
  // 松手再清掉内联值交还 CSS，补一段 .2s 吸附到开/关终态（见 clearDrag）。
  // 内联样式优先级高于 html.pd-open 的样式表规则，所以拖动中不必改类。
  function setDrag(px) {
    drawer.style.transition = 'none';
    drawer.style.transform = 'translateX(' + px + 'px)';
  }
  // 侧栏宽度口径与 CSS 的 --pd-w 一致（min(80vw, 320px)）：松手阈值按它算，
  // 不按视口宽度——同一段位移在宽屏上更容易够到比例，手感会不一致。
  function panelWidth() {
    return Math.min(window.innerWidth * 0.8, 320);
  }
  function clearDrag() {
    drawer.style.transition = '';
    drawer.style.transform = '';
  }
  function inHorizontalScroller(node) {
    for (var i = 0; node && node.nodeType === 1 && i < 6; i++, node = node.parentNode) {
      if (node.scrollWidth > node.clientWidth + 4) return true;
    }
    return false;
  }
  // 安卓原生壳：抽屉是原生 View，页面里那份已经藏起来了。手指位移要交给原生层，
  // 否则「贴指」只能贴那个看不见的 div。PocketUI.drawerDrag 由 MainActivity 提供。
  function nativeDrag() {
    try {
      if (window.PocketUI && typeof window.PocketUI.drawerDrag === 'function') return window.PocketUI;
    } catch (e) {}
    return null;
  }
  // 两侧开合壳也会直接改：底栏 ☰、左缘接管条、返回键、以及原生侧的互斥。页面这份
  // isOpen / rOpen 只在它自己开关时才变，两份一岔开就出两种症状——真的有一块开着却
  // 按方向去拉另一块，两块板同时露出来；或者页面以为某块开着、把它当成「往回收」，
  // 滑屏幕中间毫无反应。起手那一刻问壳要一次真实状态（同步 JS→Java，只读两个布尔）。
  function syncPanelState() {
    var ui = nativeDrag() || nativeRight();
    if (!ui || typeof ui.panelState !== 'function') return;
    var st = '';
    try { st = String(ui.panelState() || ''); } catch (e) { return; }
    if (st.length < 2) return;
    isOpen = st.charAt(0) === '1';
    rOpen = st.charAt(1) === '1';
  }

  // 手机上有原生接管时页面这套就不装：两套同时活着，同一只手会被各算一次，
  // 表现就是「打架」。页面只留下上报锁横滑那一条（见下）。
  var NATIVE_PANELS = !!(nativeDrag() && nativeRight());
  if (!NATIVE_PANELS) {
  // 整页手势只有这一套。监听必须挂在**捕获阶段**：DSH 的手机布局自己也接管横滑，
  // 冒泡阶段的监听一旦被 stopPropagation 就永远收不到（实测表现为整页完全不触发）。
  // 捕获阶段先看到事件，只在确认是横向时才 preventDefault，纵向滚动照旧放行给页面。
  document.addEventListener('touchstart', function (ev) {
    if (ev.touches.length !== 1) { drag = null; return; }
    // 两块板都关着时才让页面自己的横滑先走；开着的那块板盖在页面上，没有元素要抢。
    if (!isOpen && !rOpen && inHorizontalScroller(ev.target)) { drag = null; return; }
    // 坐标取 screenX/screenY 而不是 clientX/clientY：抽屉跟手时正文会被一起推开
    // （原生壳平移 webView），客户端坐标随视图缩水，手指走 1 份只读到半份。
    drag = { x: ev.touches[0].screenX, y: ev.touches[0].screenY, dx: 0, dy: 0, lock: '', side: '' };
    syncPanelState();
    shownLeft = isOpen ? panelWidth() : 0;
    shownRight = rOpen ? rightWidth() : 0;
  }, { passive: false, capture: true });
  document.addEventListener('touchmove', function (ev) {
    if (!drag || ev.touches.length !== 1) return;
    var t = ev.touches[0];
    var dx = t.screenX - drag.x;
    var dy = t.screenY - drag.y;
    drag.dx = dx;
    drag.dy = dy;
    if (!drag.lock && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
      drag.lock = Math.abs(dx) > Math.abs(dy) * 1.5 ? 'x' : 'y';
      if (drag.lock === 'x') drag.side = pickPanel(dx);
    }
    if (drag.lock !== 'x' || !drag.side) return;
    var step = panelStep(drag.side, dx);
    if (!step) return;
    ev.preventDefault();
    panelDragTo(drag.side, step);
    drag.dragged = true;
  }, { passive: false, capture: true });
  document.addEventListener('touchend', function () {
    if (!drag) return;
    var d = drag;
    drag = null;
    if (d.lock !== 'x' || !d.side) return;
    if (d.dragged) panelClear(d.side);
    panelSettle(d.side, d.dragged ? panelStep(d.side, d.dx) : 0);
  }, { capture: true });
  document.addEventListener('touchcancel', function () {
    if (!drag) return;
    var d = drag;
    drag = null;
    if (d.lock !== 'x' || !d.side) return;
    if (d.dragged) panelClear(d.side);
    panelSettle(d.side, 0);
  }, { capture: true });
  }

  // 有原生接管时页面只剩这一件事：这一指落在横向可滚元素里就立刻告诉壳，别抢这一手。
  // 必须同步报——壳在 ACTION_MOVE 就已经判定接管了，晚一帧它就吃掉了。
  if (NATIVE_PANELS) {
    document.addEventListener('touchstart', function (ev) {
      var ui = nativeDrag();
      if (!ui || typeof ui.lockSwipe !== 'function') return;
      try { ui.lockSwipe(!!inHorizontalScroller(ev.target)); } catch (e) {}
    }, { passive: true, capture: true });
  }

  // 哪块板该接这段手势：已经开着的那块优先（它盖在最上面），都关着就按方向选。
  // 这就是互斥的全部实现——一个值，不需要两侧各写一条「另一块开着就别跟」。
  function pickPanel(dx) {
    // 露出量优先于开合布尔：拖到一半松手没够阈值时，那块板已经回弹，
    // 但拖动当下的露出量仍是它，手势必须继续归它，不能再被另一侧接走。
    if (shownLeft > 1) return PANEL_LEFT;
    if (shownRight > 1) return PANEL_RIGHT;
    if (isOpen) return PANEL_LEFT;
    if (rOpen) return PANEL_RIGHT;
    if (dx > 0) return PANEL_LEFT;
    if (dx < 0) return PANEL_RIGHT;
    return '';
  }
  // 关着时只认「拉出来」的方向、开着时只认「推回去」的方向：反方向的位移当 0，
  // 另一块板才有机会接住同一段手势。
  function panelStep(side, dx) {
    var open = side === PANEL_LEFT ? isOpen : rOpen;
    if (side === PANEL_LEFT) return open ? Math.min(0, dx) : Math.max(0, dx);
    return open ? Math.max(0, dx) : Math.min(0, dx);
  }
  // 拖动期把位移套到那块板上。原生壳两侧入口本来就不同（左侧传位移、右侧传
  // 面板露出多少），差异只留在这一个函数里，手势层不再分开写。
  function panelDragTo(side, dx) {
    if (side === PANEL_LEFT) {
      var w = panelWidth();
      // 露出量按「面板宽度 + 位移」算：开着时画布已被推到底，再往回收就递减。
      shownLeft = Math.max(0, Math.min(w, dx + (isOpen ? w : 0)));
      var nat = nativeDrag();
      if (nat) { try { nat.drawerDrag(Math.round(dx)); } catch (e) {} return; }
      var base = isOpen ? 0 : -w;
      setDrag(Math.max(-w, Math.min(0, base + dx)));
      return;
    }
    var rw = rightWidth();
    // 手指左移（dx 负）面板才进来：关着从 0 起、开着从满宽起，再减掉位移。
    // 写成 base + dx 的话，关着时轻轻一拉就是「几乎全开」，开着时一推就跳到「几乎全关」。
    var rbase = rOpen ? rw : 0;
    var px = Math.max(0, Math.min(rw, rbase - dx));
    shownRight = px;
    setRightDrag(px);
  }
  function panelClear(side) {
    if (side === PANEL_LEFT) clearDrag(); else clearRightDrag();
  }
  // 松手：关着时要够过 1/3 才算「拉出来」，够不到回弹；开着时往回收方向一推就收——
  // 收回去不该也要求划够 1/3，那会变成得划两三次才关得掉。左右共用这一条规则。
  function panelSettle(side, dx) {
    var open = side === PANEL_LEFT ? isOpen : rOpen;
    var wantOpen = side === PANEL_LEFT ? dx > 0 : dx < 0;
    var limit = (side === PANEL_LEFT ? panelWidth() : rightWidth()) * PANEL_SETTLE_RATIO;
    var next;
    if (open) {
      // dx === 0 是手势被取消（touchend 没拖动、touchcancel）：停在原状。
      next = wantOpen || dx === 0;
    } else {
      next = wantOpen && Math.abs(dx) > limit;
    }
    if (side === PANEL_LEFT) {
      shownLeft = next ? panelWidth() : 0;
      var nat = nativeDrag();
      if (nat) { try { nat.drawerSettle(next); } catch (e) {} return; }
      if (next === open) return;
      if (next) openDrawer(); else closeDrawer();
      return;
    }
    shownRight = next ? rightWidth() : 0;
    var natRight = nativeRight();
    if (natRight) { try { natRight.rightSettle(next); } catch (e) {} return; }
    if (next === open) return;
    if (next) openRight(); else closeRight();
  }

  // 真机排查用：壳侧 tap 不到这些闭包，留在页面上才能一眼看出「手势到底进来没有」。
  window.__pocketDrawer = {
    open: openDrawer,
    close: closeDrawer,
    // 原生自己开关时（底栏 ☰、左缘接管条、返回键、App 级手势）回调这个：
    // 不同步的话页面还当它关着，下一手会去拉另一块板。
    sync: function (open) {
      isOpen = !!open;
      shownLeft = isOpen ? panelWidth() : 0;
      // 原生壳是唯一的开关入口，它不会走 openDrawer/closeDrawer：上一次竖屏
      // 推送或横屏停靠留下的类要在这里摘掉，否则页面一直少一块宽度。
      if (nativeShell()) {
        document.documentElement.classList.remove('pd-dock');
        document.documentElement.classList.remove('pd-open');
      }
    },
    state: function () { return { open: isOpen, edge: EDGE_PX, ratio: PANEL_SETTLE_RATIO, touched: !!drag }; }
  };

  // ---------- 右侧栏：积分（向左滑拉开、向右滑关闭，跟手） ----------
  // 数据只读本包 client 写在 window.__DCC_CREDITS__ 上的结构化快照
  // （它每次渲染都刷新一次，带 at 时间戳）。这里不重拉任何接口：积分要过宿主同源鉴权、
  // 还有账号级的限流语义，自己再算一遍必然和宿主面板对不上。
  // 面板开着时每 2 秒比一次 at，变了就重画；关掉就停表，不留定时器。
  // 面板自己的状态只留两样：开着没有、以及积分快照的签名。拖动与阈值都在上面
  // 那套共用控制器里，这里不再存第二份拖动状态。
  var RD_CREDITS_MS = 2000;
  var isOpen = false;
  var rOpen = false;
  var rTimer = 0;
  var rSig = '';

  var rMask = document.createElement('div');
  rMask.id = '__pocket_cmask';
  var rDrawer = document.createElement('aside');
  rDrawer.id = '__pocket_credits';
  rDrawer.setAttribute('aria-hidden', 'true');
  // B 版双章节：不设顶栏、不设 × 关闭按钮。产物与积分同级标题，关闭靠遮罩/宿主/拖拽。
  var rBody = text('div', 'pr-body');
  rDrawer.appendChild(rBody);
  // 挂在 documentElement 上（与遮罩一致）：body 的顶层子节点会被左侧抽屉的
  // 推送位移整块右移，fixed 的右面板挂在那里也会跟着动。
  document.documentElement.appendChild(rMask);
  document.documentElement.appendChild(rDrawer);

  // ---- 会话产物章节（B 版）：与积分同级，数据由壳 eval 进 window.__pocketArtifacts ----
  // 形状 { at, servers:[{ id, name, platform?, artifacts:[{path,name,source,description?,added?,deleted?}], error? }] }。
  // 当前这一台由 LINKS 里的 .cur 认；远程页自己 fetch 的是同一台机器的同源代理，
  // 所以下载链接拼相对路径即可（FILE_DOWNLOAD_PATH 由壳注入，不在 JS 里硬编码）。
  var aBox = document.createElement('div');
  aBox.id = '__pocket_artifacts';
  aBox.className = 'pr-sec';
  var aDash = text('div', 'pr-dash');
  aBox.appendChild(aDash);
  var aHead = text('div', 'pr-srow');
  aHead.appendChild(text('span', 'pr-stitle', __pocketT('会话产物')));
  var aTime = text('span', 'pr-time');
  aHead.appendChild(aTime);
  var aCount = text('span', 'pr-cnt');
  aHead.appendChild(aCount);
  aBox.appendChild(aHead);
  rBody.appendChild(aBox); // 积分章节在其后，两块同级
  var aSig = '';

  // 积分章节（B 版）：与产物同级。陶土短线 + 标题行（积分 / 时间 / 渠道数）+ 内容体。
  var rCredits = text('div', 'pr-sec');
  rCredits.appendChild(text('div', 'pr-dash'));
  var rCreditsHead = text('div', 'pr-srow');
  rCreditsHead.appendChild(text('span', 'pr-stitle', __pocketT('积分')));
  var rCreditsTime = text('span', 'pr-time');
  rCreditsHead.appendChild(rCreditsTime);
  var rCreditsCount = text('span', 'pr-cnt');
  rCreditsHead.appendChild(rCreditsCount);
  rCredits.appendChild(rCreditsHead);
  var rCreditsBody = text('div', 'pr-cbody');
  rCredits.appendChild(rCreditsBody);
  rBody.appendChild(rCredits);

  // 三窗口额度：与积分同级的一节，读快照的 goQuota；没有就整节隐藏。
  var rGoQuota = document.createElement('div');
  rGoQuota.className = 'pr-sec pr-go';
  rGoQuota.style.display = 'none';
  rGoQuota.appendChild(text('div', 'pr-dash'));
  var rGoHead = text('div', 'pr-srow');
  rGoHead.appendChild(text('span', 'pr-stitle', __pocketT('OpenCode Go 额度')));
  rGoQuota.appendChild(rGoHead);
  var rGoBody = text('div', 'pr-go-body');
  rGoQuota.appendChild(rGoBody);

  /** 重建正文时先把两块同级章节挂回去：清 rBody 会把它们一起清掉。 */
  function resetBody() {
    rBody.textContent = '';
    rBody.appendChild(aBox);
    rBody.appendChild(rGoQuota);
    rBody.appendChild(rCredits);
  }

  /** 找到「当前这台机器」的产物行：按 LINKS 里标 .cur 的 id 取。 */
  function currentArtifacts(data) {
    var servers = (data && data.servers) || [];
    var curId = '';
    for (var i = 0; i < LINKS.length; i++) if (LINKS[i].cur) curId = LINKS[i].id;
    for (var j = 0; j < servers.length; j++) if (servers[j].id === curId) return servers[j];
    return null;
  }

  /**
   * 产物区刷新：只改文字与链接，不整块重建（滚动中不跳）。
   * 文件名来自 DSH 宿主，一律走 textContent / setAttribute，不按 HTML 拼。
   */
  function renderArtifacts() {
    var data = window.__pocketArtifacts;
    var cur = currentArtifacts(data);
    var artifacts = (cur && cur.artifacts) || [];
    var sig = '';
    for (var i = 0; i < artifacts.length; i++) {
      sig += '|' + (artifacts[i].path || '') + ':' + (artifacts[i].name || '') + ':' + (artifacts[i].source || '');
    }
    sig += '#' + (cur && cur.error ? cur.error : '') + '#' + artifacts.length;
    // 时间先刷：产物内容没变但快照 at 更新时，标题行的时间也该跟着走，不能冻住。
    aTime.textContent = (data && data.at) ? clockTime(data.at) : '';
    if (sig === aSig) return;
    aSig = sig;
    // 清掉旧行，保留短线 + 标题行节点。
    aBox.textContent = '';
    aBox.appendChild(aDash);
    aBox.appendChild(aHead);
    aCount.textContent = (cur && cur.error) ? '' : __pocketT('{count} 项', { count: artifacts.length });
    if (cur && cur.error) {
      var err = text('div', 'pa-empty', cur.error);
      aBox.appendChild(err);
      return;
    }
    if (!artifacts.length) {
      aBox.appendChild(text('div', 'pa-empty', __pocketT('暂无产物')));
      return;
    }
    for (var k = 0; k < artifacts.length; k++) {
      var a = artifacts[k] || {};
      var row = text('div', 'pa-row');
      // 下载链接：相对路径走同源代理，token 取页面里已注入的 PIN，path/name 都 URL 编码。
      var href = '__FILE_DOWNLOAD_PATH__'
        + '?path=' + encodeURIComponent(a.path || '')
        + '&name=' + encodeURIComponent(a.name || '')
        + '&token=' + encodeURIComponent(pin || '');
      var link = document.createElement('a');
      link.className = 'pa-name';
      link.setAttribute('href', href);
      link.setAttribute('download', a.name || '');
      link.textContent = a.name || a.path || __pocketT('产物');
      row.appendChild(link);
      var meta = '';
      if (a.source === 'delivered') meta = __pocketT('交付');
      else if (a.source === 'changed') meta = __pocketT('改动 {counts}', { counts: a.added || a.deleted ? '+' + (a.added || 0) + ' −' + (a.deleted || 0) : '' });
      if (meta) row.appendChild(text('span', 'pa-meta', meta));
      aBox.appendChild(row);
    }
  }

  // 壳算出新产物快照后用 eval 写 window.__pocketArtifacts，setter 接住立刻重画。
  Object.defineProperty(window, '__pocketArtifacts', {
    set: function (next) { if (!next) return; renderArtifacts(); },
    configurable: true
  });

  /** 千分位；没有数值（插件还没读到）写破折号，不写 0——0 是「真的没积分」。 */
  function num(n) {
    if (n === null || n === undefined || n === '' || isNaN(n)) return '—';
    return String(Math.round(Number(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  function clockTime(ms) {
    var d = ms ? new Date(ms) : null;
    if (!d || isNaN(d.getTime())) return '';
    return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  }
  /** 文字没变就不赋值：赋值本身会打乱选区、也白算一次排版。 */
  function setText(el, value) {
    var s = String(value);
    if (el.textContent !== s) el.textContent = s;
  }

  /**
   * 千分位快照 → 面板骨架。只在第一次（或渠道数量变了）调用；
   * 之后 refreshCredits() 只按顺序改文字，节点不重建。
   * 每 2 秒清空重画一次会让正在滚的列表跳回原位、几十个节点重建还会卡。
   */
  var rRows = { sum: [], groups: [] };
  /** 三圆环只在快照带完整 goQuota 时画；缺字段消费方整节隐藏，不画假 0。 */
  function buildGoQuota(quota) {
    rGoBody.textContent = '';
    var rings = text('div', 'pr-go-rings');
    for (var qi = 0; qi < quota.windows.length; qi++) {
      var w = quota.windows[qi] || {};
      var percent = Math.min(100, Math.max(0, Number(w.percent) || 0));
      var item = text('div', 'pr-go-item');
      var ring = text('div', 'pr-go-ring');
      ring.style.setProperty('--p', String(percent));
      if (w.level && w.level !== 'ok') ring.setAttribute('data-level', w.level);
      ring.appendChild(text('span', 'pr-go-num', Math.round(percent) + '%'));
      item.appendChild(ring);
      item.appendChild(text('div', 'pr-go-label', w.label || ''));
      item.appendChild(text('div', 'pr-go-reset', w.resetText || ''));
      rings.appendChild(item);
    }
    rGoBody.appendChild(rings);
    if (quota.monthlyHigh === true) {
      var monthly = quota.windows[2] || {};
      rGoBody.appendChild(text('div', 'pr-go-alert', __pocketT('月度额度已用 {percent}%', { percent: Math.round(Number(monthly.percent) || 0) })));
    }
  }
  function buildCredits(data) {
    var totals = data.totals || {};
    var groups = data.groups || [];
    rRows = { sum: [], groups: [] };
    rCreditsCount.textContent = __pocketT('{count} 渠道', { count: groups.length });
    rCreditsTime.textContent = data.at ? clockTime(data.at) : '';

    var sum = text('div', 'pr-sum');
    [[__pocketT('总积分'), 'sum'], [__pocketT('临期'), 'expiring'], [__pocketT('限流'), 'limited']].forEach(function (pair) {
      var cell = text('div', 'pr-cell');
      var k = text('span', 'k', pair[0]);
      var v = text('span', 'v');
      cell.appendChild(k);
      cell.appendChild(v);
      sum.appendChild(cell);
      rRows.sum.push(v);
    });
    rCreditsBody.appendChild(sum);

    for (var gi = 0; gi < groups.length; gi++) {
      var g = groups[gi] || {};
      var accounts = g.accounts || [];
      var box = text('div', 'pr-g');
      var head = text('div', 'pr-gh');
      var ghName = text('span', 'n');
      var ghSum = text('span', 'v');
      head.appendChild(ghName);
      head.appendChild(ghSum);
      box.appendChild(head);
      var note = accounts.length ? null : text('div', 'pr-note', __pocketT('没有可显示的账号'));
      if (note) box.appendChild(note);
      var rows = [];
      for (var bi = 0; bi < accounts.length; bi++) {
        var row = text('div', 'pr-a');
        row.appendChild(text('span', 'dot'));
        // 文字都走 textContent：渠道名与账号名来自宿主，按 HTML 拼会被当成标签。
        var rn = text('span', 'n');
        var rlim = text('span', 'lim');
        var rex = text('span', 'ex');
        var rv = text('span', 'v');
        row.appendChild(rn);
        row.appendChild(rlim);
        row.appendChild(rex);
        row.appendChild(rv);
        box.appendChild(row);
        rows.push({ el: row, n: rn, lim: rlim, ex: rex, v: rv });
      }
      rCreditsBody.appendChild(box);
      rRows.groups.push({ name: ghName, sum: ghSum, rows: rows });
    }
    if (!groups.length) rCreditsBody.appendChild(text('div', 'pr-note', __pocketT('插件正在读取积分，稍等会自动刷新。')));
  }

  /** 骨架在、渠道数没变时只改文字。返回 false 表示得重建骨架。 */
  function patchCredits(data) {
    var groups = data.groups || [];
    if (rRows.groups.length !== groups.length) return false;
    var totals = data.totals || {};
    var sumText = [
      totals.hasCredits === false ? '—' : num(totals.credits),
      totals.expiringSoon ? num(totals.expiringSoon) : '—',
      totals.limited ? __pocketT('{count} 个', { count: totals.limited }) : '—',
    ];
    for (var si = 0; si < sumText.length; si++) setText(rRows.sum[si], sumText[si]);

    for (var gi = 0; gi < groups.length; gi++) {
      var g = groups[gi] || {};
      var accounts = g.accounts || [];
      var slot = rRows.groups[gi];
      if (slot.rows.length !== accounts.length) return false;
      var groupSum = 0;
      var known = false;
      for (var ai = 0; ai < accounts.length; ai++) {
        var c = accounts[ai] ? accounts[ai].credits : null;
        if (c !== null && c !== undefined && !isNaN(c)) { groupSum += Number(c); known = true; }
      }
      setText(slot.name, g.name || __pocketT('未命名渠道'));
      setText(slot.sum, known ? num(groupSum) : '—');
      for (var bi = 0; bi < accounts.length; bi++) {
        var a = accounts[bi] || {};
        var r = slot.rows[bi];
        if (a.current) r.el.classList.add('cur'); else r.el.classList.remove('cur');
        setText(r.n, a.name || __pocketT('账号'));
        setText(r.lim, a.limit ? String(a.limit) : '');
        setText(r.ex, a.expiringSoon > 0 ? __pocketT('临期 {count}', { count: num(a.expiringSoon) }) : '');
        setText(r.v, num(a.credits));
      }
    }
    return true;
  }

  /** 距上次手指滚动不足这么久就不刷新：手指刚走开别把列表从底下拽回来。 */
  var R_SCROLL_HOLD_MS = 800;
  var rScrollAt = 0;
  rBody.addEventListener('scroll', function () { rScrollAt = Date.now(); }, { passive: true });

  function renderCredits() {
    // 产物区与积分共用这一条 2 秒节拍：积分数据由页面拉、产物数据由壳 eval 补推，
    // 但重画都在这里发生——不另起一个定时器，省得开合抽屉时两处状态对不上。
    renderArtifacts();
    var data = window.__DCC_CREDITS__;
    var quotaObj = data && data.goQuota;
    var quotaStr = quotaObj ? JSON.stringify(quotaObj) : '';
    var nat = nativeRight();
    if (nat) {
      // 真原生面板才是可见的那一份：整份快照推过去，页面这边一个节点都不碰。
      // 去重仍用 at|status 这套签名，所以「2 秒一拍」不会变成「2 秒推一次同样的东西」。
      if (!data || !data.totals) {
        // 推一个可辨认的空态标记，不要推空串：空白面板分不清「通路没通」和
        // 「通路通了但没有数据」，真机上只能靠猜。原生侧按这个标记写说明。
        if (rSig === 'nodata') return;
        rSig = 'nodata';
        try { nat.rightSet('{"nodata":true}'); } catch (e) {}
        return;
      }
      // 去重交给原生：它按「内容」比对，内容没变就只换时间、不重建列表。
      // 这边若按 at|status 去重，原生每 2 秒收到的就是一次全量重建，看着就是闪。
      rSig = 'live';
      try { nat.rightSet(JSON.stringify(data)); } catch (e) {}
      return;
    }
    if (!data || !data.totals) {
      if (rSig === '') return;              // 空态也幂等：反复写会白白打断布局
      rSig = '';
      rCreditsTime.textContent = '';
      resetBody();
      rGoQuota.style.display = 'none';
      var empty = text('div', 'pr-empty');
      empty.appendChild(document.createTextNode(__pocketT('还没有读到积分数据。')));
      empty.appendChild(document.createElement('br'));
      empty.appendChild(document.createTextNode(__pocketT('本包积分模块还没加载完，或插件版本过旧。')));
      rCreditsBody.appendChild(empty);
      return;
    }
    // 滚动期间这一拍直接跳过：2 秒一次的重排叠在惯性滚动上，手感就是「卡」。
    if (Date.now() - rScrollAt < R_SCROLL_HOLD_MS) return;
    var at = data.at || 0;
    var sig = at + '|' + (data.status || '') + '|Q:' + quotaStr;
    if (sig === rSig) return;
    var rebuilt = !rRows.sum.length;
    if (!rebuilt) {
      if (patchCredits(data)) {
        rSig = sig;
        rCreditsTime.textContent = at ? clockTime(at) : '';
        return;
      }
      resetBody();
      rRows = { sum: [], groups: [] };
    }
    rSig = sig;
    buildCredits(data);
    patchCredits(data);
    if (quotaStr && Array.isArray(quotaObj.windows) && quotaObj.windows.length === 3) {
      buildGoQuota(quotaObj);
      rGoQuota.style.display = '';
    } else {
      rGoQuota.style.display = 'none';
    }
  }

  // 安卓原生壳的顶栏/底栏是原生 View，页面 CSS 藏不到它们：请原生让位。
  // 上下留白不在这里算：WebView 已经被 MainActivity.applyBarsPadding 让出系统栏，
  // 视口顶端就在状态栏下沿；面板再叠一次 inset 就是重复计算（面板顶上会空一大块）。
  function nativeChrome() {
    try {
      if (window.PocketUI && typeof window.PocketUI.setChromeHidden === 'function') return window.PocketUI;
    } catch (e) {}
    return null;
  }
  /**
   * 右侧抽屉由原生壳画的桥。
   *
   * 有它就说明可见的那一份面板不是页面里这个 DOM：开合、跟手、画像素都归原生，
   * 页面只负责两件它才有的事——认手势、把快照推过去。之所以这么分，是因为
   * 网页版面板被 WebView 的上下边距裁着，够不到顶底栏那两行，只能反过来把顶底栏
   * 藏掉；原生那一份铺满全高，顶底栏就能跟正文一起被推开，和左侧抽屉对称。
   */
  function nativeRight() {
    try {
      if (window.PocketUI && typeof window.PocketUI.rightOpen === 'function') return window.PocketUI;
    } catch (e) {}
    return null;
  }
  // 面板由原生画时，页面里这一份连同遮罩一起藏掉。不删节点：桌面端、以及还没装
  // 新壳的旧版本仍然靠它们，删了会在那些场合变成「点了没反应」。
  if (nativeRight()) {
    document.documentElement.classList.add('pd-ncred');
    // 类名有可能被页面自己整串重写（换主题那类操作），内联样式不会。
    // 两条都上，网页版面板就不会在某一刻又冒出来盖在上面。
    rDrawer.style.display = 'none';
    rMask.style.display = 'none';
  }
  function setChrome(hidden) {
    // 真原生面板不藏顶底栏：它们跟着位移走，藏了反而和左侧不对称。
    if (nativeRight()) return;
    var nat = nativeChrome();
    if (nat) { try { nat.setChromeHidden(!!hidden); } catch (e) {} }
  }
  // 安卓返回键：原生侧靠这个标记决定「先收积分面板」还是退页。
  function tellRight(open) {
    try { if (window.PocketUI && window.PocketUI.setRightDrawerOpen) window.PocketUI.setRightDrawerOpen(!!open); } catch (e) {}
  }

  function openRight() {
    if (rOpen) return;
    rOpen = true;
    var nat = nativeRight();
    if (nat) {
      try { nat.rightOpen(); } catch (e) {}
    } else {
      setChrome(true);
      rDrawer.classList.add('open');
      rDrawer.setAttribute('aria-hidden', 'false');
      rMask.classList.add('open');
      document.documentElement.classList.add('pd-rdraw');
      tellRight(true);
    }
    rSig = '';              // 打开先画一帧：关着时插件可能已经刷新过好几次
    renderCredits();
    if (!rTimer) rTimer = setInterval(function () { if (rOpen) renderCredits(); }, RD_CREDITS_MS);
  }
  function closeRight() {
    if (!rOpen) return;
    rOpen = false;
    var nat = nativeRight();
    if (nat) {
      try { nat.rightClose(); } catch (e) {}
    } else {
      rDrawer.classList.remove('open');
      rDrawer.setAttribute('aria-hidden', 'true');
      rMask.classList.remove('open');
      document.documentElement.classList.remove('pd-rdraw');
      tellRight(false);
      setChrome(false);
    }
    if (rTimer) { clearInterval(rTimer); rTimer = 0; }
  }

  function rightWidth() {
    // 原生面板的宽度由原生 Theme.drawerWidth 定：与 CSS 的 min(80vw, 320px) 同口径。
    if (nativeRight()) return Math.min(window.innerWidth * 0.8, 320);
    return rDrawer.getBoundingClientRect().width || window.innerWidth * 0.8;
  }
  // 面板停在 translateX(px) 时，露出来的宽度是 w - px，正文就按这个让开。
  // 关着时也能拖：pd-rdraw 在这一刻就挂上，位移量由内联变量顶住，所以从 0 长出来而不是跳一下。
  function setRightDrag(px) {
    var nat = nativeRight();
    if (nat) { try { nat.rightDrag(Math.round(px)); } catch (e) {} return; }
    var w = rightWidth();
    var root = document.documentElement;
    root.classList.add('pd-rdrag');
    root.style.setProperty('--pd-rslide', (-(w - px)) + 'px');
    root.classList.add('pd-rdraw');
    rDrawer.style.transition = 'none';
    rDrawer.style.transform = 'translateX(' + px + 'px)';
  }
  function clearRightDrag() {
    // 原生那边由 openRight / closeRight 自己吸附到底，页面没有内联位移要清。
    if (nativeRight()) return;
    var root = document.documentElement;
    root.classList.remove('pd-rdrag');
    root.style.removeProperty('--pd-rslide');
    // 拖到一半取消、且本来就没开：把临时挂上的推送态一起撤掉
    if (!rOpen) root.classList.remove('pd-rdraw');
    rDrawer.style.transition = '';
    rDrawer.style.transform = '';
  }

  rMask.addEventListener('click', closeRight);
  // 面板里点任何地方都不该穿到下面那层页面。
  rDrawer.addEventListener('click', function (ev) { ev.stopPropagation(); });

  // 真机排查用：与左侧抽屉同一套入口，Shell 侧也能直接开关。
  window.__pocketRightDrawer = {
    open: openRight,
    close: closeRight,
    // 原生那边自己收起来时（返回键、面板上的 ×）回调这个：不同步的话页面还当它开着，
    // 之后再想拉开会因为 rOpen 为真直接 return，看起来就是「点了没反应」。
    sync: function (open) {
      rOpen = !!open;
      if (!rOpen) {
        if (rTimer) { clearInterval(rTimer); rTimer = 0; }
        return;
      }
      // App 级手势、返回键、面板上的 × 都直接开关原生面板，页面并不知道。
      // 这里补一帧并起表：不补的话面板拉得开、里面永远是空的（积分只由页面推给壳）。
      rSig = '';
      renderCredits();
      if (!rTimer) {
        rTimer = setInterval(function () { if (rOpen) renderCredits(); }, RD_CREDITS_MS);
      }
    },
    state: function () { return { open: rOpen, ratio: PANEL_SETTLE_RATIO, sig: rSig, touched: !!drag }; }
  };
  window.__pocketCloseRightDrawer = closeRight;
})();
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
    // 挂在右侧栏键右边：底栏最后两颗是「右侧栏 / 横竖屏」，与设计稿顺序一致。
    var right = bar.querySelector('#__pocket_right') || bar.querySelector('.pbr .gear');
    if (!right) return;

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
      btn.setAttribute('aria-label', on ? __pocketT('切换到竖屏') : __pocketT('切换到横屏'));
      btn.title = on
        ? __pocketT('横屏模式（电脑版页面）：点此切回竖屏')
        : __pocketT('竖屏模式：点此切横屏并使用电脑版页面');
    }
    btn.addEventListener('click', function () {
      try { bridge.toggle(); } catch (e) {}      // 原生侧会重载页面，图标由下次注入同步
    });
    right.insertAdjacentElement('afterend', btn);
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
    // setup 闭包要捕获一份 shared 给通知点击回调；.manage() 还要用原句柄。
    let setup_shared = shared.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            let shared = setup_shared;
            // updater 插件只支持桌面端；安卓走系统应用市场，不在这里检查更新。
            #[cfg(desktop)]
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;
            // 桌面平台适配层：dialog 选文件、fs 只读文件。能力与权限只在 desktop profile
            // 声明，安卓壳走 Kotlin 自己的选择器，不注册这两个插件。
            #[cfg(desktop)]
            {
                app.handle().plugin(tauri_plugin_dialog::init())?;
                app.handle().plugin(tauri_plugin_fs::init())?;
                // 任务通知由 App 自己投递；点击回调把 sessionId 映射回会话。
                app.handle().plugin(tauri_plugin_notification::init())?;
                use tauri_plugin_notification::NotificationExt;
                let notice_shared = shared.clone();
                let notice_app = app.handle().clone();
                app.handle().notification().on_action(move |performed| {
                    handle_notice_click(&notice_app, &notice_shared, performed);
                })?;
                // 通知由 App 订阅插件 SSE 流实时接收；插件不再发 osascript。
                spawn_notice_subscribers(app.handle().clone(), shared.clone());
            }
            #[cfg(mobile)]
            let _ = app;
            Ok(())
        })
        .manage(shared.clone())
        // S2 命令分层（35 个）：9 个共用能力已转调 shell_dispatch，见各命令体的注释。
        // 其余 26 个是桌面专属：分屏 / 全览 / probe / connect / stage_bounds /
        // drawer / remote_sidebar / show_main / version / platform / fetch_text /
        // notify_network_changed / webview_probe。它们直接操作 Tauri webview 或读
        // 桌面专有 state，统一入口没有对应能力，保持原实现并在命令体注明理由。
        // S4 前端迁到 shell_call 后，按需在 shell_api 登记桌面方法再收口。
        .invoke_handler(tauri::generate_handler![
            list_servers,
            save_server,
            delete_server,
            status_all,
            connect,
            split_all,
            split_exit,
            split_state,
            split_layout,
            split_resize,
            overview_all,
            overview_exit,
            overview_state,
            overview_layout,
            overview_resize,
            probe_now,
            reserve_webview_probe_seq,
            apply_webview_probe,
            sessions_refresh,
            open_session,
            set_lan_capable,
            notify_network_changed,
            set_polling_paused,
            show_main,
            report_stage_bounds,
            set_drawer_open,
            set_shell_context,
            live_counts,
            toggle_remote_sidebar,
            app_version,
            app_platform,
            fetch_text,
            open_external,
            get_view_mode,
            set_view_mode,
            get_language,
            set_language
        ])
        .setup({
            let shared = shared.clone();
            move |app| {
                // 安卓原生壳要能反查后端：地址簿、线路状态、会话快照都从这条桥取。
                native_log::install_panic_hook();
                native_log::attach(app.handle());
                native_bridge::install(app.handle().clone(), shared.clone());
                // App 内 loopback debug 通道：随机端口 / token，端点经 debug 事件推 Kotlin 打 logcat。
                debug_http::install(app.handle().path().app_data_dir().unwrap_or_default());
                seed_language_from_system(app.handle());
                let servers = load_servers(app.handle());
                // 会话缓存与地址簿同目录：重启后第一轮探测即使全失败，抽屉也能画出上次的项目。
                let session_cache = load_sessions_cache(app.handle());
                let credits_cache = load_credits_cache(app.handle());
                {
                    let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
                    st.servers = servers;
                    st.session_cache = session_cache;
                    st.credits_snapshot = credits_cache;
                }
                // 启动时自愈一次内网地址：中转通就问电脑插件当前内网 IP，变了才写回。
                spawn_startup_lan_config_sync(app.handle().clone(), shared.clone());
                spawn_watcher(app.handle().clone(), shared.clone());
                spawn_sessions_sync(app.handle().clone(), shared.clone());
                spawn_sessions_subscribers(shared.clone(), app.handle().clone());
                spawn_artifacts_sync(app.handle().clone(), shared.clone());
                spawn_artifacts_subscribers(shared.clone());
                spawn_credits_sync(app.handle().clone(), shared.clone());
                spawn_update_check(app.handle().clone(), shared.clone());
                // 窗口是 visible:false 起的（避免白闪），正常由前端 ready 后调 show_main。
                // 前端脚本一旦崩了没人调，窗口就永远不出现 —— 兜底 4 秒后强制显示。
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    // 无条件 show：旧实现先问 is_visible()，某些 macOS 版本对
                    // visible:false 起的窗口也回 true，于是跳过 show，窗口永远不出现
                    // （用户看到的就是「打不开」）。宁可多一次幂等 show，也不赌判定。
                    std::thread::sleep(Duration::from_millis(1500));
                    if let Some(w) = handle.get_window("main") {
                        let _ = w.show();
                        #[cfg(desktop)]
                        let _ = w.unminimize();
                        let _ = w.set_focus();
                    }
                });
                // 上游 56d8e96 在 setup 里挂的 window.on_window_event（单屏对齐）已合并到
                // 下面 builder 级的单一 .on_window_event：那里同时处理分屏重排与单屏对齐，
                // 两套 resize 监听并存会互相覆盖（单屏对齐会把横排的分屏格重新铺满整窗）。
                Ok(())
            }
        })
        .on_page_load(|webview, payload| {
            // Started 与 Finished 都会触发：Started 时 DOM 还没换页，eval 会丢。
            // 只认 Finished，顺带免掉「点设置」的视图切换被跑两遍。
            if !matches!(payload.event(), PageLoadEvent::Finished) {
                return;
            }
            let url = payload.url().as_str().to_string();
            if url.contains("tauri.localhost") || url.starts_with("tauri://localhost") {
                // 抽屉底部点了「设置 / 添加电脑」：导航回本地页后替用户点一下那颗按钮
                // （手机端主 webview 挂不上导航钩子，只能先落地再切屏）。
                if let Some(view) = app_view_from_url(payload.url()) {
                    let app = webview.app_handle().clone();
                    open_app_view_in_app(&app, view);
                }
                #[cfg(mobile)]
                {
                    // 原生壳接管顶栏、底栏、工作区抽屉与设置页之后，本地页这一套必须收起，
                    // 否则真机上会同时出现两个抽屉、两个设置入口。`NATIVE_SHELL_LOCAL_JS`
                    // 给 html 挂 .native-shell，style.css 据此把页面自带的 chrome 藏掉。
                    let _ = webview.eval(NATIVE_SHELL_LOCAL_JS);
                }
                return; // 自己的页面不注入
            }
            if !(url.starts_with("http://") || url.starts_with("https://")) {
                return; // 非网页（自定义协议、about:blank 等）不注入
            }
            let app = webview.app_handle().clone();
            let shared = app.state::<Shared>().inner().clone();
            // 远程页加载完成（可能重建过 webview）后强制重铺到会话区。
            // 分屏/全览格由各自的布局负责，这里只处理单屏格。
            // set_position 在 page-load 回调线程会死锁，丢到后台线程。
            // 重铺只涉及桌面的子 WebView；手机原生壳没有这套布局。
            #[cfg(desktop)]
            {
                let label = webview.label().to_string();
                {
                    let st = shared.lock().unwrap_or_else(|e| e.into_inner());
                    let in_layout = st.split.iter().any(|l| *l == label)
                        || st.overview.iter().any(|c| pending_key(c) == label);
                    if !in_layout {
                        let app2 = app.clone();
                        let shared2 = shared.clone();
                        std::thread::spawn(move || {
                            if let Some(v) = app2.get_webview(&label) {
                                let (sx, sy, sw, sh) = stage_rect(&app2, &shared2);
                                let _ = v.set_position(LogicalPosition::new(sx, sy));
                                let _ = v.set_size(LogicalSize::new(sw, sh));
                            }
                        });
                    }
                }
            }
            // 先补内建、再画底栏：顺序不能反，底栏脚本本身也可能用到新内建。
            let _ = webview.eval(POLYFILL_JS);
            inject_bar(&app, &shared, webview);
            // 抽屉点了「这台机器的某个会话」，但页面刚加载完：补上这一跳。
            // 全览会同时加载多个格子，每格按 label 认自己那条；全览格要跨握手
            // 过渡页的第二跳继续补跳（见 session_for_page_load），不能一次消费掉。
            // 页面的 load 事件到了：JS 与插件 bundle 已经下载并执行完，「Loading plugins…」
            // 之后的等待全在宿主自己那边。进度层到这一步就能说清楚还差什么。
            report_open_progress(&app, "boot", generated::i18n::t("页面已加载，正在等插件就绪…", &[]));
            let (sid, ws) = {
                let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
                let label = webview.label().to_string();
                let sid = session_for_page_load(&mut st, &label);
                let ws = if sid.is_some() { peek_pending_workspace(&st, &label).to_string() } else { String::new() };
                (sid, ws)
            };
            if let Some(sid) = sid {
                // 抽屉加号排的待办带前缀：补建新会话，而不是切到既有会话。
                if let Some(wid) = sid.strip_prefix(PENDING_NEW_SESSION_PREFIX) {
                    report_open_progress(&app, "open", generated::i18n::t("正在新建会话…", &[]));
                    let _ = webview.eval(&new_session_js(wid));
                } else {
                    report_open_progress(&app, "open", generated::i18n::t("正在点开会话…", &[]));
                    let _ = webview.eval(&open_session_js(&sid, &ws));
                }
            } else {
                // 没有待办会话（直接打开某台电脑的首页）：页面已经到了，进度层该撤。
                report_open_progress(&app, "done", generated::i18n::t("页面已打开", &[]));
            }
        })
        .on_window_event(|window, event| {
            // 窗口一改尺寸（拖边、最大化、换 DPI 的显示器）要重排所有子 webview：
            // 分屏按横列重算各格位置（relayout_split），单屏则把页面对齐到整窗
            //（sync_views_to_window，上游 56d8e96）。两套逻辑必须走同一个处理器，
            // 否则单屏对齐会把横排的分屏格重新铺满整窗。移动端没有子 webview，整段桌面专属。
            #[cfg(desktop)]
            {
                if window.label() != "main" {
                    return;
                }
                let resized = matches!(event, tauri::WindowEvent::Resized(_) | tauri::WindowEvent::ScaleFactorChanged { .. });
                if !resized {
                    return;
                }
                let app = window.app_handle().clone();
                let shared = app.state::<Shared>().inner().clone();
                // 事件在窗口线程里派发，直接同步 set_size 在部分平台会死锁，丢到后台线程。
                std::thread::spawn(move || {
                    let (in_overview, in_split) = {
                        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
                        (!st.overview.is_empty(), !st.split.is_empty())
                    };
                    if in_overview {
                        if let Err(e) = relayout_overview(&app, &shared) {
                            eprintln!("全览重排失败：{e}");
                        }
                    } else if in_split {
                        if let Err(e) = relayout_split(&app, &shared) {
                            eprintln!("分屏重排失败：{e}");
                        }
                    } else {
                        sync_views_to_window(&app);
                    }
                });
            }
            #[cfg(mobile)]
            let _ = (window, event);
        })
        .run(tauri::generate_context!())
        .expect("启动 DSH Pocket 失败");
}





#[cfg(test)]
mod tests;

#[cfg(test)]
mod batch_d_tests {
    use super::*;

    /// 同机同会话再导航不该让全机产物订阅退订重连：gen 一变，
    /// 每台机器都要按 5 秒超时串行重拉一次产物，右栏还会空一段。
    /// 只有会话 id / 目标机器真变了才 bump，右栏缓存才需要失效重建。
    #[test]
    fn same_session_nav_does_not_bump_artifacts_gen() {
        let shared = Shared::default();
        let gen0 = shared.lock().unwrap_or_else(|e| e.into_inner()).artifacts_bus.gen();
        set_nav_target(
            &shared, "s-a".into(), "sess-1".into(), "ws-1".into(),
            "lan".into(), 0, "u-1".into(),
        );
        let gen1 = shared.lock().unwrap_or_else(|e| e.into_inner()).artifacts_bus.gen();
        set_nav_target(
            &shared, "s-a".into(), "sess-1".into(), "ws-1".into(),
            "lan".into(), 0, "u-2".into(),
        );
        let gen2 = shared.lock().unwrap_or_else(|e| e.into_inner()).artifacts_bus.gen();
        assert!(gen1 > gen0, "首次带会话的导航要 bump，右栏从空会话切到该会话");
        assert_eq!(gen2, gen1, "同机同会话同线再导航不该 bump 产物 gen");

        set_nav_target(
            &shared, "s-a".into(), "sess-2".into(), "ws-1".into(),
            "lan".into(), 0, "u-3".into(),
        );
        let gen3 = shared.lock().unwrap_or_else(|e| e.into_inner()).artifacts_bus.gen();
        assert!(gen3 > gen2, "真换会话必须 bump，右栏要换到新会话的产物");

        set_nav_target(
            &shared, "s-b".into(), "sess-2".into(), "ws-1".into(),
            "lan".into(), 0, "u-4".into(),
        );
        let gen4 = shared.lock().unwrap_or_else(|e| e.into_inner()).artifacts_bus.gen();
        assert!(gen4 > gen3, "换机器也必须 bump，目标机器的产物要重新订阅");
    }

    /// 看门狗把同一台电脑同一会话换线时，产物订阅必须按新 base 重连：
    /// SSE 建连时把 base 捕获在线程里，只换 NavTarget.channel 不会让它自己换地址。
    #[test]
    fn line_change_bumps_artifacts_gen() {
        let shared = Shared::default();
        set_nav_target(
            &shared, "s-a".into(), "sess-1".into(), "ws-1".into(),
            "relay".into(), 47821, "u-1".into(),
        );
        let gen0 = shared.lock().unwrap_or_else(|e| e.into_inner()).artifacts_bus.gen();
        set_nav_target(
            &shared, "s-a".into(), "sess-1".into(), "ws-1".into(),
            "lan".into(), 47822, "u-2".into(),
        );
        let gen1 = shared.lock().unwrap_or_else(|e| e.into_inner()).artifacts_bus.gen();
        assert!(gen1 > gen0, "同机同会话换线必须 bump，产物 SSE 要按新线路重连");

        set_nav_target(
            &shared, "s-a".into(), "sess-1".into(), "ws-1".into(),
            "lan".into(), 47822, "u-3".into(),
        );
        let gen2 = shared.lock().unwrap_or_else(|e| e.into_inner()).artifacts_bus.gen();
        assert_eq!(gen2, gen1, "同线重复导航 / 503 回切不该 bump");
    }

    /// S7：原生模式 pending_sessions 只写不消费，导航会话 id 必须来自本次点击。
    /// 连点 A→B→C 后权威停在最后点击的会话，不能被 pending 里任一条覆盖。
    #[test]
    fn nav_identity_follows_clicked_session_after_consecutive_switches() {
        let shared = Shared::default();
        {
            let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
            st.pending_sessions.insert("main".into(), "sess-a".into());
            st.pending_workspaces.insert("main".into(), "ws-a".into());
        }
        for clicked in ["sess-b", "sess-c"] {
            let (session, workspace) = {
                let st = shared.lock().unwrap_or_else(|e| e.into_inner());
                resolve_nav_identity(Some((clicked, "ws-b")), &st)
            };
            set_nav_target(
                &shared, "s-a".into(), session, workspace,
                "lan".into(), 0, String::new(),
            );
        }
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        let target = st.nav_target.as_ref().unwrap();
        assert_eq!(
            target.session_id, "sess-c",
            "连切后 NavTarget 必须等于最后点击的会话，不能取 pending map 任一条"
        );
        assert_eq!(target.workspace, "ws-b", "工作区也要来自本次点击");
    }

    /// 网页模式没有显式身份时仍从 pending 交接，页面加载后由 on_page_load 消费。
    #[test]
    fn nav_identity_falls_back_to_pending_for_web_handoff() {
        let mut st = AppState::default();
        st.pending_sessions.insert("main".into(), "sess-pending".into());
        st.pending_workspaces.insert("main".into(), "ws-pending".into());
        assert_eq!(
            resolve_nav_identity(None, &st),
            ("sess-pending".to_string(), "ws-pending".to_string())
        );
    }
}
