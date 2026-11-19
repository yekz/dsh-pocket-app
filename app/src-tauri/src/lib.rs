// DSH Pocket App 的 Rust 侧：地址簿持久化、线路探测、连接与后台回切。
//
// 一条记录最多两套入口：
//   lan（http://192.168.x.x:3081 + 密码）——同一个 Wi-Fi 下最快；
//   wan（https://xxx.trycloudflare.com + 密码）——出门在外走这条。
// 连接策略：先探内网，通就用内网；不通退到公网；连着公网时每 10 秒回探内网，
// 一旦内网通了自动切回去（用户在外面回到家不用手动点）。

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Read;
use std::net::ToSocketAddrs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

mod embed_proxy;
/// 三条连接线路（内网 / 中转 / Tailcat）的统一抽象。见 docs/方案/2026-11-18-连接线路统一抽象.md。
mod line;

mod switch;
/// 安卓原生壳的数据桥（Kotlin ↔ Rust）。见 docs/方案/2026-11-15-安卓原生化壳.md。
mod native_bridge;
mod native_log;

use tauri::webview::{PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl};

pub const POLL_SECS: u64 = 10;
/// 内网探测超时。局域网 RTT 是毫秒级：800ms 还没回就是真的不通，没必要陪着等 3 秒。
/// 改前内网/公网共用 3 秒——手机在蜂窝上探内网、或内网掉线时，每次都要干等满额。
pub const PROBE_TIMEOUT_LAN_MS: u64 = 800;
/// 公网探测超时。要过中转（外网 RTT + TLS 握手），给 1.5 秒。
pub const PROBE_TIMEOUT_WAN_MS: u64 = 1500;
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
/// 自动回切需要连续几次探测结果一致才动手（防抖）。
/// 改之前一次探测抖动就整页 navigate，内网时通时不通时会每 10 秒重载一次。
const SWITCH_STREAK: u32 = 2;
/// 切过一次线路后的静默期：这段时间内不再自动切，避免来回弹跳。
const SWITCH_COOLDOWN_SECS: u64 = 90;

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
/// 再走 reserve_probe_seq + store_probe 参与 H7 序号仲裁并记一格心跳，
/// 让面板（读心跳）与卡片（读 effectiveStatus）看到一致的可达性。
fn apply_webview_fallback(st: &mut AppState, id: &str, patch: ProbeStatusPatch) -> Result<LineStatus, String> {
    if !st.servers.iter().any(|s| s.id == id) {
        return Err("电脑不存在".to_string());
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
    let seq = reserve_probe_seq(st);
    Ok(store_probe(st, id, next, seq))
}

/// WebView 侧 fetch 复核的结果回写 Rust 状态与心跳。
///
/// 安全边界（当前态）：Tauri v1 没有 per-command ACL，generate_handler 注册的命令
/// 对已加载的 webview 都可调用——本命令与 probe_now / set_lan_capable 同级，
/// 没有新增任何网络监听面。安全靠三件事：id 必须在地址簿存在、字段白名单
/// （ProbeStatusPatch）、以及 store_probe 的序号仲裁（慢的旧回写不覆盖新探测）。
/// 不在应用层做 token 校验：现有命令都没有，引入会造成不一致。
#[tauri::command]
fn apply_webview_probe(app: AppHandle, state: tauri::State<Shared>, id: String, patch: ProbeStatusPatch) -> Result<LineStatus, String> {
    let ls = {
        let mut st = state.lock().unwrap();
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
        let want = server.tailcat_url.trim();
        let fallback = line::TailcatState::default();
        let own = tailcat_states.iter().find(|t| !want.is_empty() && t.address.trim() == want)
            .unwrap_or(&fallback);
        let ctx = ProbeCtx {
            lan_capable,
            tailcat: own,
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
        if let Some(base) = resolve_tailcat_base(own, &server.tailcat_url) {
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
pub const LAN_NO_WIFI_NOTE: &str = "手机没连 Wi-Fi，内网连不上";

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
    st.net_changed_pending = true;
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
        self.state.lock().unwrap().gen
    }

    /// 推流来了一帧：只置 dirty 并唤醒聚合线程，订阅线程不必动。
    fn signal(&self) {
        let mut s = self.state.lock().unwrap();
        s.dirty = true;
        self.wake_agg.notify_one();
    }

    /// 地址簿 / 网络 / 前台状态变了：订阅线程按新 gen 重连，聚合线程也立刻跑一轮。
    fn bump_gen(&self) {
        {
            let mut s = self.state.lock().unwrap();
            s.gen = s.gen.wrapping_add(1);
            s.dirty = true;
        }
        self.wake_agg.notify_one();
        self.wake_sub.notify_all();
    }

    /// 聚合线程：有 dirty 就消费掉立刻返回，否则等推流信号或兜底超时。
    fn wait(&self, timeout: Duration) {
        let mut guard = self.state.lock().unwrap();
        if guard.dirty {
            guard.dirty = false;
            return;
        }
        let (mut guard, _) = self.wake_agg.wait_timeout(guard, timeout).unwrap();
        guard.dirty = false;
    }

    /// 订阅线程：等 gen 变化 / 前台恢复的信号，超时也返回好重新检查状态。
    fn wait_signal(&self, timeout: Duration) {
        let guard = self.state.lock().unwrap();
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
    /// 已经拼好 token / pending 参数的完整入口地址。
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
    /// 每台机器上一次成功读到的项目与会话。在线那轮写入，离线那轮回填并落盘，
    /// 重启后从 sessions-cache.json 读回——抽屉不再因为「这台连不上」而整块消失。
    session_cache: HashMap<String, CachedWorkspaces>,
    /// 最近一次拉到的「所有电脑的产物」快照。远程页抽屉由壳 eval 注入这份快照。
    artifacts_snapshot: serde_json::Value,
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
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            servers: Vec::new(),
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
            session_cache: HashMap::new(),
            artifacts_snapshot: serde_json::json!({ "at": 0, "servers": [] }),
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
            probe_seq_next: 0,
            probe_seq: HashMap::new(),
            tailcat_states: Vec::new(),
            tailcat_nodekey: String::new(),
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
    st.nav_target = Some(NavTarget {
        seq,
        server_id: server_id.clone(),
        session_id: session_id.clone(),
        workspace: workspace.clone(),
        channel: channel.clone(),
        relay_port,
        url: url.clone(),
    });
    // 派生 1：active 缓存。保留它只是为了顶栏/抽屉显示，写权只在 NavTarget。
    st.active = Some((server_id.clone(), channel));
    // 派生 2：注册这台机器的中继端口，页面首请求就不会绕过中继。
    if relay_port > 0 {
        drop(st);
        remember_relay_port(&server_id, relay_port);
    }
    seq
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
pub(crate) fn nav_state_payload(shared: &Shared) -> serde_json::Value {
    let st = shared.lock().unwrap_or_else(|e| e.into_inner());
    let authority = st.nav_target.as_ref().map(|t| serde_json::json!({
        "seq": t.seq,
        "serverId": t.server_id,
        "sessionId": t.session_id,
        "workspace": t.workspace,
        "channel": t.channel,
        "relayPort": t.relay_port,
        "url": t.url,
    }));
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
    let consistent = active_matches && (seq.is_none() || !line_relay.is_null());
    serde_json::json!({
        "authority": authority,
        "active": st.active,
        "seq": seq,
        "relayPort": target_port,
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
    let (payload, changed) = {
        let mut st = shared.lock().unwrap();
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
            // 原生壳没有页面，`emit` 走不到它，单独推一条给 JNI。
            // 形状与 `shell.status` 一致（每台机器一条），别把裸 HashMap 推过去：
            // 原生侧的解析器按 `servers` 数组读，推错形状它会静默丢包。
            native_bridge::push_status(shared);
            let _ = app.emit("pocket://status", payload);
        }
    }
}

/// 打开会话的进度：原生进度层按 stage 逐条显示。
///
/// 两条通道都要发。网页侧那条（`pocket://progress`）给还在本地列表页的旧路径用；
/// 原生那条（`openProgress`）给进度层用——跨机器切会话要导航，导航一走本地页的 JS
/// 就没了，只有 JNI 这条路能一直把后半程报到 Kotlin。
pub(crate) fn report_open_progress(app: &AppHandle, stage: &str, text: impl Into<String>) {
    let text = text.into();
    let payload = serde_json::json!({ "stage": stage, "text": text });
    native_bridge::push_event("openProgress", &payload);
    let _ = app.emit("pocket://open-progress", payload);
}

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

/// App 自身的小开关，单独一个文件：和地址簿分开，避免改开关时把密码写坏。
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Settings {
    /// 面板页是否搬到 127.0.0.1（嵌入模式同 site 的前提）。
    loopback_panel: bool,
    /// 视图模式：'native' 本地聊天 / 'web' 远程整页。缺省 web。
    view_mode: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self { loopback_panel: true, view_mode: "web".to_string() }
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
    s.view_mode = normalize_view_mode(&s.view_mode);
    s
}

fn write_settings(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let p = settings_path(app)?;
    let body = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    std::fs::write(&p, body).map_err(|e| format!("写设置失败：{e}"))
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
                format!("超时（{}ms 没响应）", timeout_ms)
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

/// App 自发的请求都带这个头：代理侧据此把「App 后台轮询」排除在
/// 密码猜错锁定之外（否则 PIN 一过期就把手机 IP 锁死，页面全 401 → 内容白屏）。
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
            return (false, ms, 0, "域名解析超时".to_string(), String::new());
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
pub const RELAY_IP_A: &str = "127.0.0.1";
pub const RELAY_PORT_A: u16 = 47821;
pub const RELAY_IP_B: &str = "127.0.0.2";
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
    let slots = RELAY_SLOTS.lock().unwrap_or_else(|e| e.into_inner());
    match slots.iter().find(|(id, _)| id == machine) {
        Some((_, p)) => (relay_ip_for_port(*p).to_string(), *p),
        None => {
            let p = effective_relay_port();
            (relay_ip_for_port(p).to_string(), p)
        }
    }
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
    if cur.scheme() != "http" {
        return false;
    }
    // 页面停在中继上就是本机回环地址：换线只换转发目标，不重载页面。
    let host = cur.host_str().unwrap_or_default();
    host == RELAY_IP_A || host == RELAY_IP_B
}

/// 桌面端没有中继，这个判定恒假。
#[cfg(desktop)]
fn page_on_relay(_app: &AppHandle) -> bool {
    false
}

/// 两个地址是不是同一个来源（scheme + host + port）。
///
/// 只比这三样，不比完整 URL：页面进了 DSH 之后地址栏是
/// `https://<slug>.dsh-pocket.chonghuo.vip:8443/?token=…&dsh-pocket-pending=1`，
/// 而 `entry_url` 拼出来的还带着 token、没有 pending，拿整串比永远不等。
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
    // 有中继时页面永远停在 127.0.0.1:<端口>，三条线的真实入口都不在这个地址上，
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
/// 会话推流端点（与 lib/sessions.mjs 的 SESSIONS_STREAM_PATH 同值，守卫测试盯着）。
const SESSIONS_STREAM_PATH: &str = "/__dsh-pocket/sessions/stream";
/// 会话产物快照端点（与 lib/artifacts.mjs 的 ARTIFACTS_PATH 同值，守卫测试盯着）。
const ARTIFACTS_PATH: &str = "/__dsh-pocket/artifacts";
/// 会话产物推流端点（与 lib/artifacts.mjs 的 ARTIFACTS_STREAM_PATH 同值，守卫测试盯着）。
const ARTIFACTS_STREAM_PATH: &str = "/__dsh-pocket/artifacts/stream";
/// 原生事件 kind：右侧抽屉产物区（Kotlin NativeShellSink.KIND_ARTIFACTS 同值）。
const KIND_ARTIFACTS: &str = "artifacts";
/// 产物文件下载端点（与 lib/artifacts.mjs 的 FILE_DOWNLOAD_PATH 同值）。
/// 立面里的下载链接由壳注入这个值，不在 JS 里硬编码第二份（SSOT）。
const FILE_DOWNLOAD_PATH: &str = "/__dsh-pocket/file";
/// 任务/子代理计数端点（与 lib/live.mjs 的 LIVE_PATH 同值，守卫测试盯着）。
const LIVE_PATH: &str = "/__dsh-pocket/live";
/// AG-UI run 端点路径（与 lib/agui.mjs 的 AGUI_RUN_PATH 同值，守卫测试盯着）。
const AGUI_RUN_PATH: &str = "/__dsh-pocket/agui/run";

/// IPC 流式桥只放行本插件自己的 AG-UI 路径。
/// 这个是安全边界：command 从前端收 path，不校验就会被当成任意 URL 的代理。
fn agui_path_allowed(path: &str) -> bool {
    path.starts_with("/__dsh-pocket/agui/")
}

/// AG-UI 转发地址：带 `?token=<PIN>` 一次性过鉴权，与 sessions_url 同构。
fn agui_stream_url(base: &str, pin: &str, path: &str) -> String {
    format!("{}{}?token={}", base.trim_end_matches('/'), path, urlencode(pin.trim()))
}

/// 兜底聚合的间隔（秒）。改名/新建会话由 SSE 长连接即时唤醒，这里只兜住
/// 「订阅断了还没重连上」的那段窗口，不再靠 10 秒轮询撑实时性。
const SESSIONS_SYNC_SECS: u64 = 30;
/// SSE 长连接的连上超时（秒）：一条线连不上就换下一条试试。
const SESSIONS_STREAM_CONNECT_SECS: u64 = 5;
/// SSE 长连接的单次读超时（秒）。插件每 20 秒发一次 `: ping` 心跳，读超时要大于它，
/// 否则连接会被误判断开。超时返回当作「这一拍没数据」继续读，不拆线。
const SESSIONS_STREAM_READ_SECS: u64 = 30;
/// 一条 SSE 流断开后的重连退避（秒）：插件重启时要给它时间回来，也不该空转猛连。
const SESSIONS_STREAM_RETRY_SECS: u64 = 3;
/// AG-UI 转发读超时（秒）。lib/agui.mjs 一轮最长 120s，这里留足余量；
/// SSE 是流式响应，不能设整体 timeout，只设单次读超时。
const AGUI_READ_TIMEOUT_SECS: u64 = 130;
/// Channel 每次 send 的载荷上限。Tauri 2 对 >=1024 字节的 InvokeResponseBody::Raw
/// 走 fetch 通道（plugin:__TAURI_CHANNEL__|fetch），Android WebView 本地页上该通道
/// 取不到数据，块会静默丢失（真机实测：后端读完 12670 字节，前端只拿到 195 字节）。
/// 切成 <1024 强制走 eval 直注通道，该通道已在真机验证可用。
const MAX_CHANNEL_CHUNK: usize = 512;
/// 插件没有推流端点（404）时的退避（秒）：这类机器由 30 秒兜底轮询覆盖，
/// 订阅线程按这个间隔慢重试，升级插件后一个周期内就能接上，绝不空转猛连。
const SESSIONS_STREAM_OLD_PLUGIN_RETRY_SECS: u64 = 60;
/// 订阅线程等待「地址簿/网络/前台变化」的周期（秒）：即使没信号也定期回看状态。
const SESSIONS_SUB_IDLE_SECS: u64 = 5;

/// 单台机器拉快照的超时（毫秒）。内网抖一下不该让抽屉等三秒。
const SESSIONS_TIMEOUT_MS: u64 = 2500;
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

/// 取一次更新清单；没配地址或网络失败都返回 None（保持上一次的缓存）。
///
/// 只做「取回来放着」，比版本号、挑哪个包这些判断留给用它的地方——
/// 壳只需要知道「最新版本号是多少、这一端该下哪个文件」。
pub(crate) fn fetch_update_info() -> Option<serde_json::Value> {
    if UPDATE_URL.is_empty() {
        return None;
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
        .ok()?;
    let body = res.into_string().ok()?;
    let data: serde_json::Value = serde_json::from_str(&body).ok()?;
    if !data.get("version").is_some_and(|v| v.is_string()) {
        return None;
    }
    Some(data)
}

/// 取到清单后推给已经开着的页面。
///
/// 立面里的 `UPDATE` 是**注入那一刻**烘进脚本的常量：App 刚起来就先打开了页面时，
/// 那次 fetch 多半还没回来，页面里那份就是 null（点版本号只会说「还没配更新服务器」）。
/// 所以取到之后要补推一次，立面的点击处理优先读 `window.__pocketUpdate`。
fn push_update_info(app: &AppHandle, shared: &Shared) {
    let info = shared.lock().unwrap().update_info.clone();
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
                    let mut st = shared.lock().unwrap();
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

/// 订阅推流的地址：同样带 `?token=<PIN>`。SSE 是长连接，PIN 只在建连时校验一次。
fn sessions_stream_url(base: &str, pin: &str) -> String {
    format!("{}{}?token={}", base.trim_end_matches('/'), SESSIONS_STREAM_PATH, urlencode(pin.trim()))
}

/// 产物快照地址：带 `?token=<PIN>` 一次性通过鉴权。
/// 不传 session 参数：插件侧会解析当前会话（Rust 壳带不出 sessionId）。
fn artifacts_url(base: &str, pin: &str) -> String {
    format!("{}{}?token={}", base.trim_end_matches('/'), ARTIFACTS_PATH, urlencode(pin.trim()))
}

/// 产物推流地址：SSE 长连接，PIN 只在建连时校验一次。
fn artifacts_stream_url(base: &str, pin: &str) -> String {
    format!("{}{}?token={}", base.trim_end_matches('/'), ARTIFACTS_STREAM_PATH, urlencode(pin.trim()))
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
    std::fs::write(&p, body).map_err(|e| format!("写会话缓存失败：{e}"))?;
    // 里面有项目路径与会话标题：仅本用户可读（与地址簿同一惯例）。
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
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

/// 读一台机器当前会话的任务/子代理计数（底栏胶囊用）。
///
/// 与 [collect_sessions] 不同，这里**不聚合全网**：底栏要的是「我现在看的这条会话
/// 有没有东西在跑」，逐台机器试一遍会让每 3 秒的轮询变成一串超时。所以先按地址簿
/// 里的服务器顺序试，第一条能连上的就返回，全失败回 `None`（底栏保持原样，不闪）。
pub(crate) fn fetch_live_counts(shared: &Shared, session_id: &str) -> Option<serde_json::Value> {
    if session_id.trim().is_empty() {
        return None;
    }
    let (servers, statuses) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        (st.servers.clone(), st.status.clone())
    };
    let agent = build_probe_agent(SESSIONS_TIMEOUT_MS);
    for server in &servers {
        for (channel, base, pin) in sessions_candidates(server, statuses.get(&server.id)) {
            let url = format!(
                "{}{}?session={}&token={}",
                base.trim_end_matches('/'),
                LIVE_PATH,
                urlencode(session_id.trim()),
                urlencode(pin.trim())
            );
            let Ok(res) = app_tagged(agent.get(&url)).call() else { continue };
            if res.status() >= 400 {
                // 401/429 说明这条线要密码或被锁：换下一条线试，别在这里停下。
                continue;
            }
            let Ok(body) = res.into_string() else { continue };
            let Ok(mut doc) = serde_json::from_str::<serde_json::Value>(&body) else { continue };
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
fn fetch_sessions(channel: &str, base: &str, pin: &str) -> Result<serde_json::Value, (u16, String)> {
    let agent = build_probe_agent(SESSIONS_TIMEOUT_MS);
    // App 后台请求带 x-dsh-pocket-app：代理据此不算「猜密码」，否则 PIN 过期时
    // 每轮 ?token= 都记一次失败，能把 IP 锁在限速窗里（源码安全审计）。
    let res = app_tagged(agent.get(&sessions_url(base, pin)))
        .call()
        .map_err(|e| (0, why_failed(&e, SESSIONS_TIMEOUT_MS)))?;
    let code = res.status();
    // 线路名只从 LineId 取：以前按 lan/else 二分，relay 与 tailcat 都被叫成「公网」。
    let line = line::LineId::parse(channel).map_or("线路", |l| l.label());
    // 404 是个特殊信号：线路是通的，但这台电脑的插件还没有会话推送接口（版本旧）。
    // 说清楚比让用户以为「没会话」有用——升级插件后抽屉里才会出现它。
    if code == 404 {
        return Err((404, format!(
            "{line} 线路通了，但这台电脑的插件还没有会话推送接口；把它的 dsh-pocket 插件升级到 0.3.63 以上"
        )));
    }
    // 401/429：密码不对，或者刚被代理的限速锁住。调用方要据此进入冷却，
    // 否则后台轮询会一直拿错密码去试，把 IP 锁死在「尝试次数过多」上。
    if code == 401 || code == 403 || code == 429 {
        return Err((code, format!("{line} 线路要求密码：密码可能已更新，或被多次尝试临时锁定")));
    }
    if code >= 400 {
        return Err((code, format!("{line} 线路回了 {code}")));
    }
    let body = res.into_string().map_err(|e| (0, format!("读快照失败：{e}")))?;
    serde_json::from_str(&body).map_err(|e| (0, format!("快照不是合法 JSON：{e}")))
}

/// 聚合一次所有机器的快照。纯取数，不发事件（测试直接调它）。
fn collect_sessions(shared: &Shared) -> serde_json::Value {
    let (servers, statuses, lan_capable, holds, cached) = {
        let st = shared.lock().unwrap();
        // 用落盘过的缓存而不是上一轮快照：重启后第一轮就能回填上次的项目。
        let cached = st.session_cache.clone();
        (
            st.servers.clone(),
            st.status.clone(),
            st.lan_capable,
            st.session_auth_hold.clone(),
            cached,
        )
    };
    let now = Instant::now();
    // 这一轮里新出现的「密码不对/被锁」要写回状态，下一轮直接跳过（见 session_auth_hold 注释）。
    let mut hold_until: Vec<(String, Instant)> = Vec::new();
    let mut entries: Vec<serde_json::Value> = Vec::with_capacity(servers.len());

    for server in &servers {
        let status = statuses.get(&server.id);
        let line = sessions_line(server, status);
        // 冷却期内不碰这台：继续拿同一个错密码去试，只会让限速锁一直续期。
        if let Some(until) = holds.get(&server.id) {
            if *until > now {
                let left = (*until - now).as_secs().max(1);
                entries.push(session_entry_json(
                    server,
                    line,
                    None,
                    cached.get(&server.id),
                    Some(format!("密码不对或刚被临时锁定，{left} 秒后自动重试；也可以现在在设置里改掉密码")),
                ));
                continue;
            }
        }
        // 手机明确没连 Wi-Fi 时不试内网：每条内网线都要等满超时，
        // 而结果注定不通，纯浪费射频（和探测那边 `lan_capable` 同一个判断）。
        let mut candidates = sessions_candidates(server, status);
        if !lan_capable {
            candidates.retain(|c| c.0 != "lan");
        }
        if candidates.is_empty() {
            entries.push(session_entry_json(server, None, None, cached.get(&server.id), None));
            continue;
        }
        // 逐条线试：一条拉到就停（抽屉要的是「能连上的都显示出来」，
        // 不是「等探测结论说通了才去拉」——那会让没探测过的机器永远空白）。
        let mut last_err: Option<String> = None;
        let mut done = false;
        crate::native_log::log(format!(
            "拉会话 {} 线={} 内网开关={}",
            server.name,
            candidates.len(),
            lan_capable
        ));
        for (channel, base, pin) in candidates {
            match fetch_sessions(channel, &base, &pin) {
                Ok(snapshot) => {
                    entries.push(session_entry_json(
                        server,
                        Some((channel, base, pin)),
                        Some(snapshot),
                        cached.get(&server.id),
                        None,
                    ));
                    done = true;
                    break;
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
        if !done {
            entries.push(session_entry_json(server, line, None, cached.get(&server.id), last_err));
        }
    }

    if !hold_until.is_empty() {
        let mut st = shared.lock().unwrap();
        for (id, until) in hold_until {
            st.session_auth_hold.insert(id, until);
        }
    }

    for entry in &mut entries {
        // 抽屉的机器行只显示**当前这条线**的延迟：以前内网、公网各画一行，
        // 用户要自己在两条读数里猜「现在到底走哪条」。线路名用全称（内网/中转/Tailcat）。
        let st = statuses.get(entry["id"].as_str().unwrap_or(""));
        let line = entry["channel"]
            .as_str()
            .and_then(line::LineId::parse);
        let active = match (st, line) {
            (Some(s), Some(l)) if s.ok_for(l) && s.ms_for(l) > 0 => s.ms_for(l),
            _ => 0,
        };
        entry["lanMs"] = serde_json::json!(st.map(|s| if s.lan_ok && s.lan_ms > 0 { s.lan_ms } else { 0 }).unwrap_or(0));
        entry["wanMs"] = serde_json::json!(st.map(|s| if s.wan_ok && s.wan_ms > 0 { s.wan_ms } else { 0 }).unwrap_or(0));
        entry["tailcatMs"] = serde_json::json!(st.map(|s| if s.tailcat_ok && s.tailcat_ms > 0 { s.tailcat_ms } else { 0 }).unwrap_or(0));
        entry["lineLabel"] = serde_json::json!(line.map_or("", |l| l.label()));
        // 切网中：延迟读数已经不代表新网了，界面要写「切换中」而不是继续显示旧数字。
        entry["switching"] = serde_json::json!(st.map(|s| s.switching).unwrap_or(false));
        if active > 0 {
            entry["ms"] = serde_json::json!(active);
        }
    }
    serde_json::json!({ "at": now_ms(), "servers": entries })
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

/// 聚合的唯一出口：collect → 真 diff → 写回 → emit → eval 补推。
/// SSE 来帧、兜底轮询、用户点刷新、配置变更都只调它，不再各写一份 emit。
fn recompute_sessions(app: &AppHandle, shared: &Shared) {
    let payload = collect_sessions(shared);
    let count = payload
        .get("servers")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    let cache_to_save = {
        let mut st = shared.lock().unwrap();
        // 先记这一轮在线读到的东西：离线回填与重启后的列表都靠它。
        // 内容没变不写盘，所以正常轮询不会产生磁盘写。
        let dirty = remember_workspaces(&mut st.session_cache, &payload, now_ms());
        let silent = sessions_signature(&payload) == sessions_signature(&st.sessions_snapshot);
        if !silent {
            st.sessions_snapshot = payload.clone();
        }
        (silent, dirty.then(|| st.session_cache.clone()))
    };
    let (silent, cache) = cache_to_save;
    if let Some(cache) = cache {
        if let Err(e) = write_sessions_cache(app, &cache) {
            eprintln!("写会话缓存失败：{e}");
        }
    }
    if silent {
        crate::native_log::log(format!("会话重算：内容没变（{count} 台），不重推"));
        return;
    }
    crate::native_log::log(format!("会话快照已更新：{count} 台"));
    #[cfg(desktop)]
    sync_overview(app, shared, &payload);
    // 同上：原生抽屉吃这一条，页面那条也照旧。
    native_bridge::push_event("sessions", &payload);
    let _ = app.emit("pocket://sessions", payload.clone());
    push_sessions_snapshot(app, &payload);
}

/// 后台聚合线程：等 SSE 信号或低频兜底，醒来就委托给 [`recompute_sessions`]。
/// 一次改名会连来好几帧，[`SessionsBus::signal`] 把它们合并成一次重算。
fn spawn_sessions_sync(app: AppHandle, shared: Shared) {
    let bus = shared.lock().unwrap().sessions_bus.clone();
    std::thread::spawn(move || loop {
        if !shared.lock().unwrap().polling_paused {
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
        let st = shared.lock().unwrap();
        (st.servers.clone(), st.status.clone(), st.lan_capable, st.session_auth_hold.clone())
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
fn stream_sessions(shared: &Shared, base: &str, pin: &str, gen: u64) -> StreamOutcome {
    // SSE 绝不能设整体 .timeout()：那是整个请求的截止时间，长连接几分钟后会被掐断。
    // 只设连上超时与单次读超时，靠插件每 20 秒的 `: ping` 心跳续命。
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(SESSIONS_STREAM_CONNECT_SECS))
        .timeout_read(Duration::from_secs(SESSIONS_STREAM_READ_SECS))
        .redirects(0)
        .build();
    // 每次重连都带 ?token=<PIN>：带上 x-dsh-pocket-app，代理才不把它记成「猜密码」，
    // 否则 PIN 过期时重连风暴会把 IP 锁在限速窗里（源码安全审计）。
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
    let bus = shared.lock().unwrap().sessions_bus.clone();
    let mut reader = res.into_reader();
    let mut buf = [0u8; 2048];
    let mut quiet = 0u32;
    loop {
        // 每拍读之前重新判定：gen 一变（或前台挂起）就立刻收线，管理线程按新 gen 重开。
        // 读超时只累加 quiet，下一拍的 shouldDropStream 立刻收线，不给新订阅留双连窗口。
        let drop = {
            let st = shared.lock().unwrap();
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

/// 一台机器一条长连接的订阅线程。断线退避重连，配置一变就收线退出。
fn subscribe_sessions(shared: Shared, bus: Arc<SessionsBus>, base: String, pin: String, gen: u64) {
    loop {
        // 后台挂起时收线：用户看不见时不占着一条长连接。回到前台由 bump_gen 唤醒重连。
        let paused = shared.lock().unwrap().polling_paused;
        if paused || bus.gen() != gen {
            return;
        }
        match stream_sessions(&shared, &base, &pin, gen) {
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
fn spawn_sessions_subscribers(shared: Shared) {
    let bus = shared.lock().unwrap().sessions_bus.clone();
    std::thread::spawn(move || {
        let mut spawned: HashMap<String, u64> = HashMap::new();
        loop {
            let gen = bus.gen();
            if shared.lock().unwrap().polling_paused {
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
                std::thread::spawn(move || subscribe_sessions(s, b, base, pin, gen));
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
fn fetch_artifacts(channel: &str, base: &str, pin: &str) -> Result<serde_json::Value, (u16, String)> {
    let agent = build_probe_agent(SESSIONS_TIMEOUT_MS);
    // 带 x-dsh-pocket-app：PIN 过期时不让每轮 ?token= 记一次猜密码（源码安全审计）。
    let res = app_tagged(agent.get(&artifacts_url(base, pin)))
        .call()
        .map_err(|e| (0, why_failed(&e, SESSIONS_TIMEOUT_MS)))?;
    let code = res.status();
    let line = line::LineId::parse(channel).map_or("线路", |l| l.label());
    // 旧插件没有产物端点：线路是通的，只是版本旧。说清楚比「没产物」有用。
    if code == 404 {
        return Err((404, format!(
            "{line} 线路通了，但这台电脑的插件没有产物端点；把 dsh-pocket 插件升级到最新版"
        )));
    }
    if code == 401 || code == 403 || code == 429 {
        return Err((code, format!("{line} 线路要求密码：密码可能已更新，或被多次尝试临时锁定")));
    }
    if code >= 400 {
        return Err((code, format!("{line} 线路回了 {code}")));
    }
    let body = res.into_string().map_err(|e| (0, format!("读产物快照失败：{e}")))?;
    serde_json::from_str(&body).map_err(|e| (0, format!("产物快照不是合法 JSON：{e}")))
}

/// 一台机器的产物行。快照里只取 artifacts 数组（generatedAt 每帧都变，不进 diff）。
fn artifact_entry_json(server: &Server, error: Option<String>, snapshot: Option<&serde_json::Value>) -> serde_json::Value {
    let mut entry = serde_json::json!({ "id": server.id, "name": server.name });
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
    entry
}

/// 聚合一次所有机器的产物快照。纯取数，不发事件（测试直接调它）。
fn collect_artifacts(shared: &Shared) -> serde_json::Value {
    let (servers, statuses, lan_capable, holds) = {
        let st = shared.lock().unwrap();
        (st.servers.clone(), st.status.clone(), st.lan_capable, st.session_auth_hold.clone())
    };
    let now = Instant::now();
    let mut hold_until: Vec<(String, Instant)> = Vec::new();
    let mut entries: Vec<serde_json::Value> = Vec::with_capacity(servers.len());

    for server in &servers {
        if let Some(until) = holds.get(&server.id) {
            if *until > now {
                let left = (*until - now).as_secs().max(1);
                entries.push(artifact_entry_json(server, Some(format!("密码不对或刚被临时锁定，{left} 秒后自动重试")), None));
                continue;
            }
        }
        let mut candidates = sessions_candidates(server, statuses.get(&server.id));
        if !lan_capable {
            candidates.retain(|c| c.0 != "lan");
        }
        if candidates.is_empty() {
            entries.push(artifact_entry_json(server, None, None));
            continue;
        }
        let mut last_err: Option<String> = None;
        let mut done = false;
        for (channel, base, pin) in candidates {
            match fetch_artifacts(channel, &base, &pin) {
                Ok(snapshot) => {
                    entries.push(artifact_entry_json(server, None, Some(&snapshot)));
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
            entries.push(artifact_entry_json(server, last_err, None));
        }
    }

    if !hold_until.is_empty() {
        let mut st = shared.lock().unwrap();
        for (id, until) in hold_until {
            st.session_auth_hold.insert(id, until);
        }
    }
    serde_json::json!({ "at": now_ms(), "servers": entries })
}

/// 真 diff 签名：去掉每轮都变的 at 与各产物项的 generatedAt，只比内容。
fn artifacts_signature(payload: &serde_json::Value) -> String {
    let mut v = payload.clone();
    if let Some(obj) = v.as_object_mut() {
        obj.remove("at");
        obj.remove("generatedAt");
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
    let payload = collect_artifacts(shared);
    let count = payload
        .get("servers")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    {
        let mut st = shared.lock().unwrap();
        if artifacts_signature(&payload) == artifacts_signature(&st.artifacts_snapshot) {
            return;
        }
        st.artifacts_snapshot = payload.clone();
    }
    crate::native_log::log(format!("产物快照已更新：{count} 台"));
    // 三路：原生抽屉（Kotlin）、Tauri 事件（页面）、立面 eval（远程页）。
    native_bridge::push_event(KIND_ARTIFACTS, &payload);
    let _ = app.emit("pocket://artifacts", payload.clone());
    push_artifacts_snapshot(app, &payload);
}

/// 产物兜底聚合线程：等 SSE 信号或低频兜底，醒来委托 [`recompute_artifacts`]。
fn spawn_artifacts_sync(app: AppHandle, shared: Shared) {
    let bus = shared.lock().unwrap().artifacts_bus.clone();
    std::thread::spawn(move || loop {
        if !shared.lock().unwrap().polling_paused {
            recompute_artifacts(&app, &shared);
        }
        bus.wait(Duration::from_secs(SESSIONS_SYNC_SECS));
    });
}

/// 一条产物 SSE 长连接。只读「有没有来数据」，不解析帧内容：
/// 聚合全在 [`collect_artifacts`] 里算（SSOT），这里再算一份必然漂移。
fn stream_artifacts(shared: &Shared, base: &str, pin: &str, gen: u64) -> StreamOutcome {
    // 只设连上/单次读超时，绝不设整体 .timeout()（长连接会被掐断）。
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(SESSIONS_STREAM_CONNECT_SECS))
        .timeout_read(Duration::from_secs(SESSIONS_STREAM_READ_SECS))
        .redirects(0)
        .build();
    let res = match app_tagged(agent.get(&artifacts_stream_url(base, pin)))
        .set("accept", "text/event-stream")
        .call()
    {
        Ok(res) => res,
        Err(ureq::Error::Status(404, _)) => return StreamOutcome::Unsupported,
        Err(_) => return StreamOutcome::Broken,
    };
    let bus = shared.lock().unwrap().artifacts_bus.clone();
    let mut reader = res.into_reader();
    let mut buf = [0u8; 2048];
    let mut quiet = 0u32;
    loop {
        let drop = {
            let st = shared.lock().unwrap();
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
fn subscribe_artifacts(shared: Shared, bus: Arc<SessionsBus>, base: String, pin: String, gen: u64) {
    loop {
        let paused = shared.lock().unwrap().polling_paused;
        if paused || bus.gen() != gen {
            return;
        }
        match stream_artifacts(&shared, &base, &pin, gen) {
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
    let bus = shared.lock().unwrap().artifacts_bus.clone();
    std::thread::spawn(move || {
        let mut spawned: HashMap<String, u64> = HashMap::new();
        loop {
            let gen = bus.gen();
            if shared.lock().unwrap().polling_paused {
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
                std::thread::spawn(move || subscribe_artifacts(s, b, base, pin, gen));
                spawned.insert(id, gen);
            }
            spawned.retain(|id, _| live.contains(id));
            bus.wait_signal(Duration::from_secs(SESSIONS_SUB_IDLE_SECS));
        }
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
    // 过渡层按 dsh-pocket-pending 藏住了首页：会话切过去后揭盖。
    // Observer 与 tick 都可能触发；__dshPocketReveal 内部有幂等保护。
    if (typeof window.__dshPocketReveal === 'function') {{
      try {{ window.__dshPocketReveal(); }} catch (e) {{}}
    }}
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
  // 标记一出现就揭盖，不必等下一次 300ms 轮询：省掉平均 150ms、最坏 300ms 的固定延迟。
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
      // 重试耗尽：钩子与列表都没点开。原地注入这条路走不通时也不能把用户
      // 钉在过渡层上，先揭盖，让他自己点一下。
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
      // 跨机器切页时过渡层按 dsh-pocket-pending 藏住了首页；新会话已发起，
      // 揭盖让宿主把它显示出来。同源注入时没有过渡层，这个调用是空转。
      if (typeof window.__dshPocketReveal === 'function') {{
        try {{ window.__dshPocketReveal(); }} catch (e) {{}}
      }}
      return; // 钩子出现就调这一次，不再重试，避免建出多条
    }}
    if (--left <= 0) {{
      if (typeof window.__dshPocketReveal === 'function') {{
        try {{ window.__dshPocketReveal(); }} catch (e) {{}}
      }}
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
    let shared = state.inner().clone();
    let workspace = workspace_id.unwrap_or_default();
    open_session_inner(&app, &shared, &id, &session_id, &workspace)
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
        return Err("会话 id 不能为空".into());
    }
    let (label, pending_key, _machine) = {
        let st = shared.lock().unwrap();
        let server = st
            .servers
            .iter()
            .find(|s| s.id == id)
            .cloned()
            .ok_or_else(|| "电脑不存在".to_string())?;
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

    #[cfg(desktop)]
    {
        // 页面已在内存里：直接切过去 + 注入。没有这个 label 就说明还没连过这台。
        if let Some(view) = app.get_webview(&label) {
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
            let st = shared.lock().unwrap();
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
                report_open_progress(app, "open", "页面已在当前电脑上，直接点开会话…");
                let _ = view.eval(&open_session_js(session_id, workspace));
                return Ok(());
            }
        }
    }

    {
        let mut st = shared.lock().unwrap();
        st.pending_sessions.insert(pending_key.clone(), session_id.to_string());
        st.pending_workspaces.insert(pending_key.clone(), workspace.to_string());
    }

    // 手机端只有一个 webview，而且它开机时停在本地列表页：只记 pending 没有任何人
    // 会去加载那台电脑，抽屉里点会话就变成「点了没反应」。这里顺着待办导航过去，
    // `dsh-pocket-pending=1` 会让目标页在 document-start 先藏住首页，等
    // on_page_load 把这条会话点开再揭。
    #[cfg(mobile)]
    {
        let mut navigated = false;
        connect_to(app, shared.clone(), id, None, false, false, Some(&mut navigated))
            .map_err(|e| format!("打开这条会话失败：{e}"))?;
        // 只有「没导航」时页面加载才会缺这一跳，需要自己消费待办。
        // 导航了就交给新页的 on_page_load——那里已经 eval 了 open_session_js。
        // 不能用 page_on_relay(app) 重查：导航异步，返回时页面可能已经变成回环口，
        // 那样会把待办从新页底下抢走、脚本打在即将销毁的旧页上，会话永远停在 hero。
        if !navigated {
            let dropped = shared.lock().unwrap().pending_sessions.remove(&pending_key);
            if dropped.is_some() {
                if let Some(view) = app
                    .get_webview_window("main")
                    .or_else(|| app.webview_windows().values().next().cloned())
                {
                    report_open_progress(app, "open", "正在点开会话…");
                    let _ = view.eval(&open_session_js(session_id, workspace));
                }
            }
        }
    }

    Ok(())
}

/// 抽屉工作区右侧的加号：切到那台机器，并在该工作区新建一条会话。
///
/// 与 `open_session_inner` 同构：页面已在内存里就直接注入新建脚本；页面还没加载
/// （手机端只有一个 webview、首次进某台机器）就记一条带前缀的待办，让
/// `on_page_load` 在加载完补建——这样点非当前机器的加号时能「先切后建」，不丢点击。
pub(crate) fn new_session_inner(
    app: &AppHandle,
    shared: &Shared,
    id: &str,
    workspace_id: &str,
) -> Result<(), String> {
    if workspace_id.trim().is_empty() {
        return Err("工作区 id 不能为空".into());
    }
    let (label, pending_key, _machine) = {
        let st = shared.lock().unwrap();
        let server = st
            .servers
            .iter()
            .find(|s| s.id == id)
            .cloned()
            .ok_or_else(|| "电脑不存在".to_string())?;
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

    #[cfg(desktop)]
    {
        if let Some(view) = app.get_webview(&label) {
            let _ = view.eval(&new_session_js(workspace_id));
            activate_view(app, shared, &label)?;
            return Ok(());
        }
    }

    #[cfg(mobile)]
    {
        let on_this_server = {
            let st = shared.lock().unwrap();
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
                return Ok(());
            }
        }
    }

    let pending = format!("{PENDING_NEW_SESSION_PREFIX}{workspace_id}");
    shared.lock().unwrap().pending_sessions.insert(pending_key.clone(), pending);

    #[cfg(mobile)]
    {
        let mut navigated = false;
        connect_to(app, shared.clone(), id, None, false, false, Some(&mut navigated))
            .map_err(|e| format!("新建会话失败：{e}"))?;
        // 同 open_session_inner：只有没导航才自己消费待办；导航了交给 on_page_load。
        if !navigated {
            let dropped = shared.lock().unwrap().pending_sessions.remove(&pending_key);
            if dropped.is_some() {
                if let Some(view) = app
                    .get_webview_window("main")
                    .or_else(|| app.webview_windows().values().next().cloned())
                {
                    report_open_progress(app, "open", "正在新建会话…");
                    let _ = view.eval(&new_session_js(workspace_id));
                }
            }
        }
    }

    Ok(())
}

/// 设置页「任务通知」开关：改的是**那台电脑插件**里的 notifyEnabled（会话结束/等你回答
/// 时由插件弹通知），不是 App 本地状态——通知本来就从页面里发出，本地存一份没有意义。
/// 走插件的 RPC 通道（与浏览器设置页同一条），因此需要带 PIN。
#[tauri::command]
fn notify_set(
    app: AppHandle,
    state: tauri::State<Shared>,
    id: String,
    on: bool,
) -> Result<bool, String> {
    let shared = state.inner().clone();
    notify_set_inner(&app, &shared, &id, on)
}

/// `notify_set` 的实体。JNI 桥（原生设置页）与 IPC 命令都转发到这里——
/// 复制一份实现迟早分叉，症状是「原生点了没反应、页面点正常」。
pub(crate) fn notify_set_inner(
    app: &AppHandle,
    shared: &Shared,
    id: &str,
    on: bool,
) -> Result<bool, String> {
    let (server, status) = {
        let st = shared.lock().unwrap();
        let server = st
            .servers
            .iter()
            .find(|s| s.id == id)
            .cloned()
            .ok_or_else(|| "电脑不存在".to_string())?;
        (server, st.status.get(id).cloned())
    };
    let (channel, base, pin) = sessions_candidates(&server, status.as_ref())
        .into_iter()
        .next()
        .ok_or_else(|| "这台电脑还没填地址或密码".to_string())?;
    // 线路名只从 LineId 取：以前按 lan/else 二分，relay 与 tailcat 都被叫成「公网」。
    let line = line::LineId::parse(channel).map_or("线路", |l| l.label());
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
        .map_err(|e| format!("{line}线路不通：{}", why_failed(&e, SESSIONS_TIMEOUT_MS)))?;
    let code = res.status();
    if code >= 400 {
        return Err(format!("{line}线路回了 {code}"));
    }
    let text = res.into_string().map_err(|e| format!("读回包失败：{e}"))?;
    let value: serde_json::Value =
        serde_json::from_str(&text).map_err(|_| "回包不是合法 JSON".to_string())?;
    let enabled = value
        .get("value")
        .and_then(|v| v.get("notifyEnabled"))
        .and_then(|v| v.as_bool())
        .unwrap_or(on);
    // 缓存里同步一份，抽屉/设置页不必等下一轮 10s 同步就能显示新状态。
    let payload = {
        let mut st = shared.lock().unwrap();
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
    let _ = app.emit("pocket://sessions", payload);
    Ok(enabled)
}

/// 设置页「逐类型通知」开关：改的是**那台电脑插件**里的 notifyKinds[kind]。
/// 与 notify_set 同一条 RPC 通道、同一份“.setEnabled”以外的 notify.setKind 端点；
/// 复制一份转发逻辑会让原生页与网页设置页逐渐分叉，因此共用 sessions_candidates 等出口。
#[tauri::command]
fn notify_set_kind(
    app: AppHandle,
    state: tauri::State<Shared>,
    id: String,
    kind: String,
    on: bool,
) -> Result<bool, String> {
    let shared = state.inner().clone();
    notify_set_kind_inner(&app, &shared, &id, &kind, on)
}

/// `notify_set_kind` 的实体。JNI 桥（原生设置页）与 IPC 命令都转发到这里。
pub(crate) fn notify_set_kind_inner(
    app: &AppHandle,
    shared: &Shared,
    id: &str,
    kind: &str,
    on: bool,
) -> Result<bool, String> {
    let (server, status) = {
        let st = shared.lock().unwrap();
        let server = st
            .servers
            .iter()
            .find(|s| s.id == id)
            .cloned()
            .ok_or_else(|| "电脑不存在".to_string())?;
        (server, st.status.get(id).cloned())
    };
    let (channel, base, pin) = sessions_candidates(&server, status.as_ref())
        .into_iter()
        .next()
        .ok_or_else(|| "这台电脑还没填地址或密码".to_string())?;
    // 线路名只从 LineId 取：以前按 lan/else 二分，relay 与 tailcat 都被叫成「公网」。
    let line = line::LineId::parse(channel).map_or("线路", |l| l.label());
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
        .map_err(|e| format!("{line}线路不通：{}", why_failed(&e, SESSIONS_TIMEOUT_MS)))?;
    let code = res.status();
    if code >= 400 {
        return Err(format!("{line}线路回了 {code}"));
    }
    let text = res.into_string().map_err(|e| format!("读回包失败：{e}"))?;
    let value: serde_json::Value =
        serde_json::from_str(&text).map_err(|_| "回包不是合法 JSON".to_string())?;
    let enabled = value
        .get("value")
        .and_then(|v| v.get("on"))
        .and_then(|v| v.as_bool())
        .unwrap_or(on);
    // 缓存里同步一份，原生设置页不必等下一轮 10s 同步就能显示新状态。
    let payload = {
        let mut st = shared.lock().unwrap();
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
    let _ = app.emit("pocket://sessions", payload);
    Ok(enabled)
}

/// 立刻聚合一次并广播：抽屉首次打开、用户点「刷新」时用，不必等下一轮。
/// 走聚合出口，保证本地页 emit 与远程页 eval 补推拿到的是同一份、且会更新缓存。
#[tauri::command]
fn sessions_refresh(app: AppHandle, state: tauri::State<Shared>) -> serde_json::Value {
    let shared = state.inner().clone();
    recompute_sessions(&app, &shared);
    let payload = shared.lock().unwrap().sessions_snapshot.clone();
    payload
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
/// 取 DefaultHasher 的十六进制（与 `embed_proxy::preferred_port` 同款手法，不引入新依赖），
/// 保证 label 只含 `[0-9a-z-]`。id 是 `new_id()` 的十六进制串、channel 只可能是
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
    let window = match app.get_window("main").or_else(|| app.windows().values().next().cloned()) {
        Some(w) => w,
        None => return,
    };
    let scale = window.scale_factor().unwrap_or(1.0);
    let size = match window.inner_size() {
        Ok(s) => s.to_logical::<f64>(scale),
        Err(_) => return,
    };
    if size.width <= 0.0 || size.height <= 0.0 {
        return;
    }
    for (label, view) in app.webviews() {
        if !label.starts_with("pocket-") {
            continue;
        }
        // 先量自己：尺寸没变就别反复 set_size（拖动窗口会连续触发 resize）。
        let current = view.size().ok().map(|s| s.to_logical::<f64>(scale));
        let same = current
            .map(|s| (s.width - size.width).abs() < 1.0 && (s.height - size.height).abs() < 1.0)
            .unwrap_or(false);
        if same {
            continue;
        }
        let _ = view.set_position(LogicalPosition::new(0.0, 0.0));
        let _ = view.set_size(LogicalSize::new(size.width, size.height));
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
        let mut st = shared.lock().unwrap();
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
        let st = shared.lock().unwrap();
        (st.split.clone(), st.split_edges.clone())
    };
    if labels.is_empty() {
        return Ok(());
    }
    let edges = effective_split_edges(&edges, labels.len());
    set_split_bounds(app, &labels, &edges)?;
    let _ = app.emit("pocket://split-layout", split_layout_payload(&labels, &edges));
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
    let window = app
        .get_window("main")
        .or_else(|| app.windows().values().next().cloned());
    let Some(window) = window else { return Ok(()) };
    let scale = window.scale_factor().unwrap_or(1.0);
    let size = window
        .inner_size()
        .map(|s| s.to_logical::<f64>(scale))
        .unwrap_or(LogicalSize::new(1024.0, 768.0));
    let (cols, _) = grid_shape(labels.len());
    let edges = effective_split_edges(edges, cols);
    let cells = grid_bounds_with_edges(size.width, size.height, labels.len(), &edges, SPLIT_GAP);
    for (label, (x, y, w, h)) in labels.iter().zip(cells) {
        if let Some(view) = app.get_webview(label) {
            let _ = view.set_position(LogicalPosition::new(x, y));
            let _ = view.set_size(LogicalSize::new(w, h));
            let _ = view.show();
        }
    }
    Ok(())
}

/// 重排全览并把最新布局广播给前端重画列分割条。
#[cfg(desktop)]
fn relayout_overview(app: &AppHandle, shared: &Shared) -> Result<(), String> {
    let (labels, edges) = {
        let st = shared.lock().unwrap();
        (overview_labels(&st.overview), st.overview_edges.clone())
    };
    if labels.is_empty() {
        return Ok(());
    }
    let (cols, _) = grid_shape(labels.len());
    let edges = effective_split_edges(&edges, cols);
    set_grid_bounds(app, &labels, &edges)?;
    let _ = app.emit("pocket://overview-layout", overview_layout_payload(&labels, &edges));
    Ok(())
}

/// 广播全览的格子表与布局（进入 / 加格 / 关格 / 退出都走它）。
#[cfg(desktop)]
fn emit_overview(app: &AppHandle, shared: &Shared) {
    let (labels, edges) = {
        let st = shared.lock().unwrap();
        (overview_labels(&st.overview), st.overview_edges.clone())
    };
    let (cols, _) = grid_shape(labels.len());
    let edges = effective_split_edges(&edges, cols);
    let _ = app.emit("pocket://overview", serde_json::json!({ "labels": labels }));
    let _ = app.emit("pocket://overview-layout", overview_layout_payload(&labels, &edges));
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
        let mut st = shared.lock().unwrap();
        st.sessions_snapshot = payload.clone();
        st.overview_closed.clear();
        plan_overview_cells(&[], &payload, &[], OVERVIEW_MAX)
    };
    if cells.is_empty() {
        return Err("现在没有进行中的会话".to_string());
    }
    let (cols, _) = grid_shape(cells.len());
    {
        let mut st = shared.lock().unwrap();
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
        let mut st = shared.lock().unwrap();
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
        let st = shared.lock().unwrap();
        (
            st.overview.iter().find(|c| pending_key(c) == label).cloned(),
            st.sessions_snapshot.clone(),
        )
    };
    let Some(cell) = cell else {
        return Err("这个分区不在全览里".to_string());
    };
    if !can_close_cell(&cell, &snapshot) {
        return Err("会话还在进行中，等它结束再关".to_string());
    }
    {
        let mut st = shared.lock().unwrap();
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
        let mut st = shared.lock().unwrap();
        st.overview_edges.clear();
        overview_labels(&std::mem::take(&mut st.overview))
    };
    for label in &labels {
        if let Some(view) = app.get_webview(label) {
            let _ = view.hide();
        }
    }
    if !labels.is_empty() {
        if let Some((id, ch)) = shared.lock().unwrap().active.clone() {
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
    overview_labels(&state.lock().unwrap().overview)
}

#[cfg(desktop)]
#[tauri::command]
fn overview_layout(state: tauri::State<Shared>) -> serde_json::Value {
    let st = state.lock().unwrap();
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
        let st = state.lock().unwrap();
        (overview_labels(&st.overview), st.overview_edges.clone())
    };
    if labels.is_empty() {
        return Err("当前不在会话全览".to_string());
    }
    let (cols, _) = grid_shape(labels.len());
    edges = effective_split_edges(&edges, cols);
    if index >= edges.len() {
        return Ok(overview_layout_payload(&labels, &edges));
    }
    let min_fraction = (SPLIT_MIN_CELL_PX / split_logical_width(&app)).min(0.45);
    edges[index] = clamp_edge(&edges, index, fraction, min_fraction);
    {
        state.lock().unwrap().overview_edges = edges.clone();
    }
    set_grid_bounds(&app, &labels, &edges)?;
    let payload = overview_layout_payload(&labels, &edges);
    let _ = app.emit("pocket://overview-layout", payload.clone());
    Ok(payload)
}

#[cfg(desktop)]
#[tauri::command]
fn overview_close(app: AppHandle, state: tauri::State<Shared>, label: String) -> Result<(), String> {
    close_overview_cell(&app, state.inner(), &label)
}

#[cfg(mobile)]
#[tauri::command]
fn overview_all(_app: AppHandle, _state: tauri::State<Shared>) -> Result<Vec<String>, String> {
    Err("手机上没有会话全览".to_string())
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
    Err("手机上没有会话全览".to_string())
}

#[cfg(mobile)]
#[tauri::command]
fn overview_close(_app: AppHandle, _state: tauri::State<Shared>, _label: String) -> Result<(), String> {
    Err("手机上没有会话全览".to_string())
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
    let window = app
        .get_window("main")
        .or_else(|| app.windows().values().next().cloned())
        .ok_or_else(|| "找不到主窗口".to_string())?;
    let scale = window.scale_factor().unwrap_or(1.0);
    let size = window
        .inner_size()
        .map(|s| s.to_logical::<f64>(scale))
        .unwrap_or(LogicalSize::new(1024.0, 768.0));
    let cells = split_bounds(
        size.width,
        size.height,
        &effective_split_edges(edges, labels.len()),
        SPLIT_GAP,
    );
    for (label, (x, y, w, h)) in labels.iter().zip(cells) {
        let Some(view) = app.get_webview(label) else { continue };
        view.set_position(LogicalPosition::new(x, y))
            .map_err(|e| format!("分屏定位失败：{e}"))?;
        view.set_size(LogicalSize::new(w, h))
            .map_err(|e| format!("分屏改尺寸失败：{e}"))?;
        let _ = view.show();
    }
    Ok(())
}

/// 退出分屏：清空分屏表，把页面尺寸恢复成铺满窗口，只留当前这格可见。
#[cfg(desktop)]
fn exit_split(app: &AppHandle, shared: &Shared) {
    // 分屏和会话全览互斥：任何「回单屏」的出口都顺便把全览收掉。
    exit_overview(app, shared);
    let labels: Vec<String> = {
        let mut st = shared.lock().unwrap();
        st.split_edges.clear();
        std::mem::take(&mut st.split)
    };
    let window = app
        .get_window("main")
        .or_else(|| app.windows().values().next().cloned());
    if let Some(window) = window.as_ref() {
        let size = window
            .inner_size()
            .ok()
            .map(|s| s.to_logical::<f64>(window.scale_factor().unwrap_or(1.0)));
        if let Some(size) = size {
            for label in &labels {
                if let Some(view) = app.get_webview(label) {
                    let _ = view.set_position(LogicalPosition::new(0.0, 0.0));
                    let _ = view.set_size(LogicalSize::new(size.width, size.height));
                }
            }
        }
    }
    // 分屏结束后回到单屏语义：只留当前 active 那格，其余收起
    if let Some((id, ch)) = shared.lock().unwrap().active.clone() {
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
        let _ = app.emit("pocket://split", serde_json::json!({ "labels": Vec::<String>::new() }));
        let _ = app.emit("pocket://split-layout", split_layout_payload(&[], &[]));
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
    // 每格身份只能从自己的 label 推：分屏格 pocket-{id}-{channel} 走 parse_view_label，
    // 全览格 pocket-ov-{id}-{channel}-{hash} 从 st.overview 里按 label 找回 OverviewCell。
    // 退回 st.active 会让全览里每一格都画成「当前那台」的工具条。
    let label = webview.label().to_string();
    let (servers, active_id, channel, status, snapshot, update, cell_label, closable) = {
        let st = shared.lock().unwrap();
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
        (
            st.servers.clone(),
            id,
            ch,
            st.status.clone(),
            st.sessions_snapshot.clone(),
            st.update_info.clone(),
            cell_label,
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
        &cell_label,
    );
    // 分屏状态在页面生命周期里会变（进分屏 / 退分屏），而注入是幂等的
    // （`#__pocket_bar` 已存在就直接 return），所以状态不能只靠模板替换传进去。
    // 改成每次重画时调一次运行时钩子，由它自己切 DOM 形态。
    let split = {
        let st = shared.lock().unwrap();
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
    // 分屏期间点某一格：**不退出分屏、也不把别的格藏起来**——那等于把分屏拆了。
    // 只把这格聚焦，并重画它的胶囊条（当前高亮要跟上）。
    let (in_split, in_overview) = {
        let st = shared.lock().unwrap();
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
    if !shared.lock().unwrap().split.is_empty() {
        exit_split(app, shared);
    }
    if !shared.lock().unwrap().overview.is_empty() {
        exit_overview(app, shared);
    }
    hide_views(app);
    let view = app
        .get_webview(label)
        .ok_or_else(|| "窗口还没准备好".to_string())?;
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
                                let _ = connect_to(&app, shared, &id, None, false, false, None);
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
            match window.add_child(builder, LogicalPosition::new(0.0, 0.0), LogicalSize::new(size.width, size.height)) {
                Ok(view) => {
                    // 分屏期间新建的页面：`enter_split` 会**预先**把 label 写进 split 表，
                    // 所以这里只要发现自己在表里，就重排一次让新格就位。
                    let (in_split, splitting, in_overview, overviewing) = {
                        let st = shared.lock().unwrap();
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
                    let _ = view.show();
                    let _ = view.set_focus();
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

/// 断线/重启恢复（issue：关掉或重启 dsh web 后 pocket 静默死亡）：
/// 对**正在使用**的这条线路重新导航一次，把僵死的页面救回来。
///
/// 为什么不能直接复用 `connect_to` / `open_view`：那两条路在 desktop 上发现 webview 已存在时
/// 只会 `activate_view`（重注底栏、不重载页面），救不了停在 401 的页面。这里直接 `navigate`
/// 到带 PIN 的 fresh 地址，服务端重新种 cookie，页面重新认证。导航会触发 `on_page_load`，
/// 底栏由 `inject_bar` 自动重注，无需额外处理。
fn recover_active_view(app: &AppHandle, id: &str, channel: &str, url: &str) {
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
        // 移动端是单 webview：只有当前确实停在远程页（http/https）时才导航，
        // 避免把列表页冲掉。与 `open_view` 的 mobile 分支取同一个 webview。
        let webview = app
            .get_webview_window("main")
            .or_else(|| app.webview_windows().values().next().cloned());
        if let Some(w) = webview {
            // `tauri::Url` 没有 Default，取不到当前地址就当不是远程页、直接不导航。
            let Ok(cur) = w.url() else {
                return;
            };
            if matches!(cur.scheme(), "http" | "https") {
                match Url::parse(url) {
                    Ok(parsed) => {
                        // 同 origin 不导航，交给页面自己重连；只有跨 origin（内网 ↔ 中转
                        // / Tailcat）才不得不重载。
                        if same_origin(&cur, &parsed) {
                            return;
                        }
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
        let st = shared.lock().unwrap();
        (st.servers.clone(), st.status.clone())
    };
    if servers.is_empty() {
        return Err("还没有添加电脑".to_string());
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
        return Err("这些电脑都还没有填地址".to_string());
    }

    // 先把分屏表写好：`open_view` 新建页面时靠它判断「这一格属于分屏」，
    // 从而走重排而不是铺满整屏。顺序就是横排的从左到右。
    let labels: Vec<String> = picked
        .iter()
        .map(|(id, ch, _)| view_label(id, ch))
        .collect();
    let edges = normalize_edges(labels.len());
    {
        let mut st = shared.lock().unwrap();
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
    let _ = app.emit("pocket://split", serde_json::json!({ "labels": labels }));
    let _ = app.emit("pocket://split-layout", split_layout_payload(&labels, &edges));
    Ok(labels)
}

/// 打开会话时挑一条「现在就能用」的线路，只读状态、不发请求。
///
/// 优先 `active`：用户眼前这条就是他刚在用的那条，换了会让上下文（密码、
/// 转发目标）对不上。其次按 `LineId::PREFERENCE` 取第一条探测过的通的线。
fn known_line(shared: &Shared, id: &str) -> Option<String> {
    let st = shared.lock().unwrap();
    let status = st.status.get(id);
    if let Some((aid, ch)) = &st.active {
        if aid == id {
            if let Some(l) = line::LineId::parse(ch) {
                if status.map(|s| s.ok_for(l)).unwrap_or(false) {
                    return Some(l.as_str().to_string());
                }
            }
        }
    }
    line::LineId::PREFERENCE
        .iter()
        .copied()
        .find(|l| status.map(|s| s.ok_for(*l)).unwrap_or(false))
        .map(|l| l.as_str().to_string())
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
) -> Result<String, String> {
    let server = {
        let st = shared.lock().unwrap();
        st.servers.iter().find(|s| s.id == id).cloned().ok_or_else(|| "电脑不存在".to_string())?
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
                    let mut st = shared.lock().unwrap();
                    st.active = Some((id.to_string(), ch.to_string()));
                }
                // 状态没变就别推（改前这里无条件 emit，切一次机器就一次全量广播）
                emit_status_if_changed(app, &shared);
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
    if probe_lines {
        report_open_progress(app, "probe", "探测线路：内网 / 中转 / Tailcat");
    } else {
        // 打开会话这条路不探测：线路刚测过、密码刚验过，再问一遍就是白等一次往返。
        let label = channel
            .as_deref()
            .and_then(line::LineId::parse)
            .map(|l| l.label().to_string())
            .unwrap_or_else(|| "已知线路".to_string());
        report_open_progress(app, "connect", format!("当前网络：{label}"));
    }

    // 「打开」改前最坏要串三刀、每刀 3 秒：探内网 3s → 验本线路密码 3s →
    // 验另一条线密码 3s，一次点击白等最多 9 秒，中途还没有任何取消手段。
    // 现在把这三件事一起并发丢出去，最坏只剩一刀（3s）；整体再由
    // CONNECT_DEADLINE_MS 兜一条总时限，超了就不再追加等待。
    let want_probe_lan = probe_lines && channel.is_none() && !server.lan_url.trim().is_empty();
    let lan_capable = if want_probe_lan {
        lan_capable_now(&shared.lock().unwrap())
    } else {
        true
    };
    let probe_lan = want_probe_lan && lan_capable;
    let precheck_started = std::time::Instant::now();

    // 探内网 + 两条线的密码预检三件事并发抛出，但结果**先成功的先用**：
    // 决定走哪条线之后，只等这条线的密码结论，不再为另一条线的 1.5 秒陪着等。
    // （改前用 thread::scope 一次性 join 全部：内网 50ms 就通了，也要等公网那条
    //  探到 3 秒超时——手机点「打开」最常见的等待就这么来的。）
    enum Pre {
        LanProbe(bool, u64),
        PinLan(Option<bool>),
        PinWan(Option<bool>),
    }
    let (tx, rx) = std::sync::mpsc::channel::<Pre>();
    let mut pending = 0usize;
    // 线路名走 LineId：`wan` 只是中转的老线上名，Tailcat 也吃中转那套地址与密码。
    let pin_expected = |ch: &str| {
        let (base, pin) = match line::LineId::parse(ch) {
            Some(line::LineId::Lan) => (&server.lan_url, &server.lan_pin),
            _ => (&server.wan_url, &server.wan_pin),
        };
        !(base.trim().is_empty() || pin.trim().is_empty())
    };
    // Tailcat 也吃中转那套密码（隧道流量在代理眼里算公网），所以「用中转密码」
    // 这件事对 Relay 与 Tailcat 同时成立。以前只判 Relay，Tailcat 会拿内网密码
    // 去问中转那条线，预检结论张冠李戴。
    let uses_wan_pin = |ch: &str| {
        matches!(
            line::LineId::parse(ch),
            Some(line::LineId::Relay) | Some(line::LineId::Tailcat)
        )
    };
    if probe_lan {
        pending += 1;
        let tx = tx.clone();
        let u = server.lan_url.clone();
        std::thread::spawn(move || {
            let (ok, ms, _) = probe(&u);
            let _ = tx.send(Pre::LanProbe(ok, ms));
        });
    }
    if probe_lines {
        // 三条线都要预检：漏了 tailcat，从 Tailcat 打开时就没有密码结论，
        // 只能等页面自己 401，用户看到的是「密码错误」而不是「改走另一条线」。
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
                let wan_pin = uses_wan_pin(ch);
                let _ = tx.send(if wan_pin { Pre::PinWan(v) } else { Pre::PinLan(v) });
            });
        }
    }
    drop(tx);

    let mut lan_probe: Option<(bool, u64)> = None;
    let mut pin_lan: Option<bool> = None;
    let mut pin_wan: Option<bool> = None;
    // 分开记「到没到」和「结论是什么」：None 结论代表「问不出来」，不能当成密码错
    let (mut pin_lan_done, mut pin_wan_done) = (false, false);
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
            let pin_ready = !pin_expected(ch)
                || if uses_wan_pin(ch) { pin_wan_done } else { pin_lan_done };
            if probe_ready && pin_ready {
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
            Ok(Pre::LanProbe(ok, ms)) => {
                lan_probe = Some((ok, ms));
                got += 1;
            }
            Ok(Pre::PinLan(v)) => {
                pin_lan = v;
                pin_lan_done = true;
                got += 1;
            }
            Ok(Pre::PinWan(v)) => {
                pin_wan = v;
                pin_wan_done = true;
                got += 1;
            }
            Err(_) => break,
        }
    }
    let (lan_probe, pin_lan, pin_wan) = (
        lan_probe.unwrap_or((false, 0)),
        pin_lan,
        pin_wan,
    );

    // 第三条线路的入口在探测状态里（Kotlin 上报的回环端口），不在地址簿。
    // 页面地址统一走 `view_entry`：有中继就停在回环口，没有才直连该线路。
    let tailcat_base = {
        let st = shared.lock().unwrap();
        st.status.get(id).map(|s| s.tailcat_base.clone()).unwrap_or_default()
    };
    let (mut chosen, mut url) = match channel.as_deref() {
        Some(c) => (c.to_string(), view_entry(&server, c, &tailcat_base).ok_or_else(|| format!("没有配置{}地址", line::LineId::parse(c).map_or("线路", |l| l.label())))?),
        None => {
            let mut picked = None;
            if want_probe_lan {
                if !lan_capable {
                    // 手机走蜂窝/离线：内网一定不可达，别让用户白等 3 秒超时
                    notify("lan-fail", "没连 Wi-Fi，直接走公网…".into());
                } else {
                    notify("lan", "正在探测内网…".into());
                    report_open_progress(app, "probe", "正在探测内网…");
                    if lan_probe.0 {
                        picked = Some(("lan".to_string(), lan_probe.1));
                    } else {
                        notify("lan-fail", "内网不通，改试公网…".into());
                        report_open_progress(app, "probe", "内网不通，改试公网…");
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
                    (c, view_entry(&server, "lan", &tailcat_base).unwrap())
                }
                None => {
                    if let Some(url) = view_entry(&server, "wan", &tailcat_base) {
                        notify("wan", "正在探测公网…".into());
                        report_open_progress(app, "probe", "正在探测公网…");
                        ("wan".to_string(), url)
                    } else if let Some(url) = view_entry(&server, "lan", &tailcat_base) {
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
    // 结果来自上面那次并发，这里不再发请求。
    let pin_of = |ch: &str| if uses_wan_pin(ch) { pin_wan } else { pin_lan };
    let deadline_hit = precheck_started.elapsed() >= Duration::from_millis(CONNECT_DEADLINE_MS);
    if let Some(false) = pin_of(&chosen) {
        let other = if matches!(line::LineId::parse(&chosen), Some(line::LineId::Relay)) { "lan" } else { "wan" };
        let other_label = line::LineId::parse(other).map_or("另一条线", |l| l.label());
        match (view_entry(&server, other, &tailcat_base), pin_of(other)) {
            (Some(other_url), Some(true)) if !deadline_hit => {
                notify("open", format!("这条线的密码变了，改走{other_label}…"));
                report_open_progress(app, "pin", format!("这条线的密码变了，改走{other_label}…"));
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
    notify("open", format!("正在打开（{}）…", line::LineId::parse(&chosen).map_or("线路", |l| l.label())));
    report_open_progress(
        app,
        "pin",
        format!("访问密码已通过（{}）", line::LineId::parse(&chosen).map_or("线路", |l| l.label())),
    );
    // 跨机器切会话：有 pending 就让目标页在 document-start 藏住首页，等
    // open_session_js 点开会话再揭。横屏还要把布局写死在 URL 里，否则首帧
    // 会按窄视口回落成手机版（用户看到「电脑版变手机版」）。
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
        let st = shared.lock().unwrap();
        let has_pending = st.pending_sessions.contains_key(&pending_label(id, &chosen))
            || line::LineId::ALL
                .iter()
                .any(|l| st.pending_sessions.contains_key(&view_label(id, l.as_str())));
        let mut params: Vec<String> = Vec::new();
        params.push(format!("{NAV_BUST_PARAM}={bust}"));
        if has_pending {
            params.push("dsh-pocket-pending=1".to_string());
        }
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
        let st = shared.lock().unwrap();
        matches!(&st.active, Some((aid, _)) if aid == id)
    };
    // 唯一权威：一次写 NavTarget + active 缓存 + 中继端口，拿到全局单调 seq。
    // 以前这里只写 st.active，端口与待办 seq 各自在别处补，导航又紧随其后——
    // 跨线程推给 Kotlin 的中继目标常常晚于首个页面请求，表现为白屏 / 吃 503。
    // session / workspace 从待办里取：connect_to 是共用的，打开会话这条路上
    // open_session_inner 已经把它们按 pending_key 记好，这里读出来带进权威。
    let (nav_session, nav_workspace) = {
        let st = shared.lock().unwrap_or_else(|e| e.into_inner());
        let sess = st.pending_sessions.values().next().cloned().unwrap_or_default();
        let ws = st.pending_workspaces.values().next().cloned().unwrap_or_default();
        (
            sess.strip_prefix(PENDING_NEW_SESSION_PREFIX).unwrap_or(&sess).to_string(),
            ws,
        )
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
            crate::native_bridge::push_event("nav", &serde_json::json!({
                "seq": t.seq,
                "serverId": t.server_id,
                "sessionId": t.session_id,
                "workspace": t.workspace,
                "channel": t.channel,
                "relayPort": t.relay_port,
                "url": t.url,
                "lineRelay": relay,
            }));
        }
    }
    report_open_progress(app, "switch", format!("切到「{}」，正在换转发目标", server.name));
    emit_status_if_changed(app, &shared);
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
        let verb = if same_machine { "打开" } else { "换电脑，重新载入" };
        report_open_progress(app, "navigate", format!("{verb}「{}」的页面…（{where_to}）", server.name));
        open_view(app, &shared, id, &chosen, &url)?;
        if let Some(flag) = did_navigate { *flag = true; }
    } else {
        // 已经停在回环口：不导航，页面自己换数据源。这一步没有「加载页面」，
        // 直接收尾，进度层不留在屏幕上等一件不会发生的事。
        report_open_progress(app, "done", "页面已在中继上，只换线路");
    }

    let mut st = shared.lock().unwrap();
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
/// 4. **回切防抖**：连续 [`SWITCH_STREAK`] 轮同向才动手，切完静默
///    [`SWITCH_COOLDOWN_SECS`] 秒；改前一次抖动就整页 navigate。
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
        loop {
            // 1 秒一跳：既能让「暂停/恢复」快速生效，也便于按台错峰。
            std::thread::sleep(Duration::from_secs(1));

            // App 在后台就整轮跳过。先判它，才不会在后台白付「建 socket 采指纹」的成本：
            // 手机被切到后台时这一跳原本照样每秒建一次 UDP socket，一天约 8.6 万次，
            // 直接把 CPU 与射频钉在高功率态（发烫的主因之一）。
            // 回到前台时不用特殊处理：next_due 里的旧时间点早就在过去了，
            // 下一跳会立刻把所有电脑判成「到点」。
            let paused = shared.lock().unwrap().polling_paused;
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
                    mark_network_changed(&mut shared.lock().unwrap());
                }
            }

            let (servers, active, lan_capable, net_rev) = {
                let st = shared.lock().unwrap();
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
                let mut st = shared.lock().unwrap();
                due.iter().map(|s| (s.id.clone(), reserve_probe_seq(&mut st))).collect()
            };
            // 多台电脑并发探，整体耗时 ≈ 最慢的那台（原来是相加）
            let tailcats: Vec<line::TailcatState> = shared.lock().unwrap().tailcat_states.clone();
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
                let mut st = shared.lock().unwrap();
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
            if let Some((id, channel)) = active.as_ref() {
                let key = (id.clone(), channel.clone());
                let ls = next_status.get(id);
                // 按 active 记的那条线取通断。字面量比较会把 relay/tailcat 读成内网，
                // 于是「内网 false→true」被当成「当前线路恢复」而误重载页面。
                let online = match (ls, line::LineId::parse(channel)) {
                    (Some(s), Some(line)) => s.ok_for(line),
                    _ => false,
                };
                if last_active_key.as_ref() != Some(&key) {
                    // 换了机器或线路：基线作废重建，本轮不触发恢复（避免刚连上就误重载）
                    last_active_key = Some(key);
                    last_online = None;
                } else if let Some(prev) = last_online {
                    if !prev && online {
                        if let Some((rid, url)) = recovery_target(Some(prev), &active, &next_status, &servers) {
                            recover_active_view(&app, &rid, &channel, &url);
                            did_recover = true;
                        }
                    }
                    last_online = Some(online);
                } else {
                    last_online = Some(online);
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
                    let mut st = shared.lock().unwrap();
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
                    let network_changed = std::mem::take(&mut st.net_changed_pending);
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
                    let _ = connect_to(&app, shared.clone(), &id, Some(ch), false, false, None);
                }
            }

            // 只有真的变了才广播（改前无条件全量推，一天 8640 次）
            emit_status_if_changed(&app, &shared);
        }
    });
}

#[tauri::command]
fn list_servers(state: tauri::State<Shared>) -> Vec<Server> {
    state.lock().unwrap().servers.clone()
}

#[tauri::command]
fn save_server(app: AppHandle, state: tauri::State<Shared>, server: Server) -> Result<Vec<Server>, String> {
    let shared = state.inner().clone();
    save_server_inner(&app, &shared, server)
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
        let mut st = shared.lock().unwrap();
        match st.servers.iter_mut().find(|s| s.id == server.id) {
            Some(existing) => *existing = server.clone(),
            None => st.servers.push(server.clone()),
        }
        let servers = st.servers.clone();
        // 地址簿一改，订阅连接池要按新列表重连、聚合线程也立刻跑一轮。
        st.sessions_bus.bump_gen();
        st.artifacts_bus.bump_gen();
        servers
    };
    write_servers(app, &servers)?;
    // 地址/密码一改，反代的上游就得跟着换；新机器则在这里拿到本机端口。
    let _ = embed_proxy::sync(app, &servers);
    Ok(servers)
}

#[tauri::command]
fn delete_server(app: AppHandle, state: tauri::State<Shared>, id: String) -> Result<Vec<Server>, String> {
    let shared = state.inner().clone();
    delete_server_inner(&app, &shared, &id)
}

/// `delete_server` 的实体，理由同 [`open_session_inner`]。
pub(crate) fn delete_server_inner(
    app: &AppHandle,
    shared: &Shared,
    id: &str,
) -> Result<Vec<Server>, String> {
    let mut st = shared.lock().unwrap();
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
    let servers = st.servers.clone();
    // 地址簿一改，订阅连接池要按新列表重连、聚合线程也立刻跑一轮。
    st.sessions_bus.bump_gen();
    st.artifacts_bus.bump_gen();
    drop(st);
    write_servers(app, &servers)?;
    // 删掉的机器要释放本机端口，否则同 id 重新加回来会撞在自己身上。
    let _ = embed_proxy::sync(app, &servers);
    #[cfg(desktop)]
    if split_changed {
        let edges = shared.lock().unwrap().split_edges.clone();
        if split_now.is_empty() {
            exit_split(app, shared);
        } else if let Err(e) = set_split_bounds(app, &split_now, &edges) {
            eprintln!("分屏重排失败：{e}");
        }
        let _ = app.emit("pocket://split", serde_json::json!({ "labels": split_now }));
        let _ = app.emit("pocket://split-layout", split_layout_payload(&split_now, &edges));
    }
    Ok(servers)
}

#[tauri::command]
fn status_all(state: tauri::State<Shared>) -> HashMap<String, LineStatus> {
    state.lock().unwrap().status.clone()
}


/// 嵌入反代状态：面板地址 + 每台机器的本机端口。前端据此决定 iframe 指向哪。
#[tauri::command]
fn embed_proxy_state(state: tauri::State<Shared>) -> serde_json::Value {
    let servers = state.lock().unwrap().servers.clone();
    embed_proxy::state_json(&servers)
}

/// 面板页搬到 127.0.0.1 的开关。远程 IPC 在真机上不成立时，前端把这个关掉，
/// 下次启动就留在本地页（嵌入退回直连，至少不白屏）。
#[tauri::command]
fn set_loopback_panel(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let mut settings = load_settings(&app);
    settings.loopback_panel = enabled;
    write_settings(&app, &settings)?;
    if !enabled {
        embed_proxy::stop_panel();
    }
    Ok(settings.loopback_panel)
}

/// 读视图模式。本地页启动时从这里同步 localStorage——网页模式下 WebView 停在远程页，
/// 读不到本地页的存储，所以 Rust 这一份才是权威。
#[tauri::command]
fn get_view_mode(app: AppHandle) -> String {
    load_settings(&app).view_mode
}

/// 写视图模式的共用实现。command 与原生桥都走这里，归一逻辑只有一份。
pub(crate) fn set_view_mode_inner(app: &AppHandle, mode: &str) -> String {
    let mut settings = load_settings(app);
    settings.view_mode = normalize_view_mode(mode);
    // 写盘失败不让内存状态跟着回退：模式切换本身要在本次运行生效，
    // 落盘失败只是「重启后可能丢」，那由日志与下次读取兜底。
    if let Err(e) = write_settings(app, &settings) {
        eprintln!("写视图模式失败：{e}");
    }
    settings.view_mode
}

/// 写视图模式。只接受 native / web，其余归一为 web。返回值是实际写入值。
#[tauri::command]
fn set_view_mode(app: AppHandle, mode: String) -> Result<String, String> {
    Ok(set_view_mode_inner(&app, &mode))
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
        .map_err(|e| format!("拉取失败：{e}"))?;
    res.into_string().map_err(|e| format!("读取失败：{e}"))
}

/// AG-UI 流式桥：把本地页的 POST /__dsh-pocket/agui/run 转发到插件端点，
/// 再把 SSE 响应用 Channel 逐块推回前端。
///
/// 动机与 fetch_text 相同（本地页在 tauri://localhost，直接 fetch 跨站会被 CORS 拦），
/// 但 AG-UI 是 SSE 长连接，不能像 fetch_text 那样整段返回，必须边读边推。
///
/// - path 只放行本插件 AG-UI 路径，杜绝被当成任意 URL 代理；
/// - 认证沿用 ?token=<PIN> + x-dsh-pocket-app（与会话快照同一套）；
/// - 线路按 lan → tailcat → relay 排序，先通先用。
#[tauri::command]
fn pocket_fetch_stream(
    state: tauri::State<Shared>,
    id: String,
    path: String,
    body: String,
    on_chunk: tauri::ipc::Channel<tauri::ipc::InvokeResponseBody>,
) -> Result<(), String> {
    if !agui_path_allowed(&path) {
        return Err(format!("路径不在白名单：{path}"));
    }
    let candidates: Vec<(String, String, String)> = {
        let st = state.lock().unwrap();
        let server = st
            .servers
            .iter()
            .find(|s| s.id == id)
            .cloned()
            .ok_or_else(|| "电脑不存在".to_string())?;
        sessions_candidates(&server, st.status.get(&server.id))
            .into_iter()
            .map(|(channel, base, pin)| (channel.to_string(), base, pin))
            .collect()
    };
    if candidates.is_empty() {
        return Err("这台电脑当前没有可用线路".into());
    }
    crate::native_log::log(format!("[agui桥] 进入 path={path} id={id} 候选线路={}", candidates.len()));

    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(SESSIONS_STREAM_CONNECT_SECS))
        .timeout_read(Duration::from_secs(AGUI_READ_TIMEOUT_SECS))
        .redirects(0)
        .build();

    let mut last_err = String::new();
    for (channel, base, pin) in candidates {
        let url = agui_stream_url(&base, &pin, &path);
        let res = match app_tagged(agent.post(&url))
            .set("content-type", "application/json")
            .set("accept", "text/event-stream")
            .send_string(&body)
        {
            Ok(res) => res,
            Err(ureq::Error::Status(code, _)) => {
                last_err = format!("{channel} HTTP {code}");
                continue;
            }
            Err(e) => {
                last_err = format!("{channel} {e}");
                continue;
            }
        };
        // 读到第一块就认为这条线可用，之后把整条流推完。
        let http_status = res.status();
        let mut reader = res.into_reader();
        let mut buf = [0u8; 4096];
        let mut got_any = false;
        let mut total = 0usize;
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    got_any = true;
                    total += n;
                    // 强制切成 <1024 的小块走 eval 直注通道：>=1024 的块走 fetch 通道，
                    // 在 Android WebView 本地页会整块丢失（真机实测丢 12475/12670 字节）。
                    // 前端按字节拼回流，碎片落在 SSE 行中间也不影响解析，只要顺序不变。
                    for piece in buf[..n].chunks(MAX_CHANNEL_CHUNK) {
                        if on_chunk
                            .send(tauri::ipc::InvokeResponseBody::Raw(piece.to_vec()))
                            .is_err()
                        {
                            crate::native_log::log(format!("[agui桥] {channel} 前端已断开，停止推送（累计 {total} 字节）"));
                            return Ok(()); // 前端已断开（比如取消发送），停止推送。
                        }
                    }
                }
                Err(e) if matches!(e.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock) => continue,
                Err(e) => {
                    if !got_any {
                        last_err = format!("{channel} 读失败：{e}");
                    }
                    break;
                }
            }
        }
        crate::native_log::log(format!(
            "[agui桥] {channel} 读完 HTTP {http_status}，累计 {total} 字节，got_any={got_any}"
        ));
        return Ok(());
    }
    Err(format!("AG-UI 转发失败：{last_err}"))
}

/// 交给系统打开链接：Android 上是 ACTION_VIEW（.apk 会先下载再拉起安装器）。
#[tauri::command]
fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| format!("打不开链接：{e}"))
}

/// 界面报告「网络环境变了」（`online` / `offline` / `navigator.connection change`）。
///
/// 一收到就清退避、清冷却、作废「没 Wi-Fi」缓存，轮询线程会在 1 秒内立刻重探一轮，
/// 4 秒后/8 秒后再补两次。改前这类事件只会更新 `lan_capable` 一个布尔值，
/// 真正的重连仍要等下一个轮询周期（最长 320 秒）。
#[tauri::command]
fn notify_network_changed(app: AppHandle, state: tauri::State<Shared>, reason: Option<String>) {
    {
        let mut st = state.lock().unwrap();
        mark_network_changed(&mut st);
        // lan/wan 可能变了：订阅连接池按新线路重连、聚合线程立刻跑一轮。
        st.sessions_bus.bump_gen();
        st.artifacts_bus.bump_gen();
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
    let changed = {
        let mut st = state.lock().unwrap();
        let changed = st.lan_capable != capable;
        if changed {
            st.lan_capable = capable;
            st.lan_capable_at = Some(Instant::now());
            // 网络类型变了：内网失败计数归零，立刻回到 25s 的短 TTL 重新试探。
            // 不归零的话，刚从蜂窝切回 Wi-Fi 时会顶着 300s 的长退避，回家半天连不上。
            st.lan_fail_streak = 0;
            // 同一台机器可能立刻就能内网直连了，把没到点的退避提前到期
            for mem in st.probe_mem.values_mut() {
                mem.fail_streak = 0;
            }
        }
        changed
    };
    if changed {
        // 内网可达性一变，订阅连接池要换线重连（lan/wan 切换）。
        state.lock().unwrap().sessions_bus.bump_gen();
        state.lock().unwrap().artifacts_bus.bump_gen();
        let shared = state.inner().clone();
        emit_status_if_changed(&app, &shared);
    }
    capable
}

/// 界面把「App 现在在不在前台」告诉后端。改前后台轮询完全没有可见性判断：
/// 用户锁屏、切到别的 App，看门狗照样每 10 秒发起一轮 HTTP 探测。
/// 现在窗口不可见就整轮跳过，回到前台立刻恢复。
#[tauri::command]
fn set_polling_paused(state: tauri::State<Shared>, paused: bool) {
    let mut st = state.lock().unwrap();
    st.polling_paused = paused;
    if !paused {
        // 恢复时清掉退避计数：前台用户期待马上看到准确状态
        for mem in st.probe_mem.values_mut() {
            mem.fail_streak = 0;
        }
    }
    // 后台挂起要收掉所有 SSE 长连接；回到前台按新 gen 重连并立刻补一轮聚合。
    st.sessions_bus.bump_gen();
    st.artifacts_bus.bump_gen();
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
    // 与看门狗 / connect 保持一致：界面说没 Wi-Fi 也只信 capability_ttl 这么久，
    // 过期后仍要真探一次。改前这里读原始布尔，手动「重新探测」在省电期内会一直跳过内网。
    let lan_capable = lan_capable_now(&state.lock().unwrap());
    // 网络 I/O 前领序号：写回时用序号仲裁，慢的旧探测不覆盖新结果。
    let probe_seq = {
        let mut st = state.lock().unwrap();
        reserve_probe_seq(&mut st)
    };
    let tailcats: Vec<line::TailcatState> = state.lock().unwrap().tailcat_states.clone();
    let probed = LineStatus::probe_server(&server, lan_capable, &tailcats);
    let ls;
    {
        let mut st = state.lock().unwrap();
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
        let st = shared.lock().unwrap();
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
                native_bridge::push_event(
                    "tailcatEnrolled",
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

pub(crate) fn probe_every_server(app: &AppHandle, shared: &Shared) {
    let servers = {
        let st = shared.lock().unwrap();
        st.servers.clone()
    };
    let lan_capable = lan_capable_now(&shared.lock().unwrap());
    // 网络 I/O 前给每台机器领序号：写回时用序号仲裁，慢的旧探测不覆盖新结果。
    let probe_seqs: HashMap<String, u64> = {
        let mut st = shared.lock().unwrap();
        servers.iter().map(|s| (s.id.clone(), reserve_probe_seq(&mut st))).collect()
    };
    let tailcats: Vec<line::TailcatState> = shared.lock().unwrap().tailcat_states.clone();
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
        let mut st = shared.lock().unwrap();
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
    connect_to(&app, state.inner().clone(), &id, channel, desktop_layout.unwrap_or(false), true, None)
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
    state.lock().unwrap().split.clone()
}

/// 前端首屏/重连时捞回完整布局：格数 + 归一化边界 + 常量，避免两套数字各写一份。
#[cfg(desktop)]
#[tauri::command]
fn split_layout(state: tauri::State<Shared>) -> serde_json::Value {
    let st = state.lock().unwrap();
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
        let st = state.lock().unwrap();
        (st.split.clone(), st.split_edges.clone())
    };
    if labels.is_empty() {
        return Err("当前不在分屏".to_string());
    }
    edges = effective_split_edges(&edges, labels.len());
    if index >= edges.len() {
        return Ok(split_layout_payload(&labels, &edges));
    }
    let min_fraction = (SPLIT_MIN_CELL_PX / split_logical_width(&app)).min(0.45);
    edges[index] = clamp_edge(&edges, index, fraction, min_fraction);
    {
        let mut st = state.lock().unwrap();
        st.split_edges = edges.clone();
    }
    set_split_bounds(&app, &labels, &edges)?;
    let payload = split_layout_payload(&labels, &edges);
    let _ = app.emit("pocket://split-layout", payload.clone());
    Ok(payload)
}

/// 移动端没有多 webview，分屏是空实现，仅为了让前端一套调用逻辑两端都能跑。
#[cfg(mobile)]
#[tauri::command]
fn split_all(_app: AppHandle, _state: tauri::State<Shared>) -> Result<Vec<String>, String> {
    Err("手机上没有分屏".to_string())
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
    Err("手机上没有分屏".to_string())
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
    let label = line.map_or("线路", |l| l.label());
    let switching = st.map(|s| s.switching).unwrap_or(false);
    let ms = match (st, line) {
        (Some(s), Some(l)) if s.ok_for(l) && s.ms_for(l) > 0 => s.ms_for(l),
        _ => 0,
    };
    let known = ms > 0 && !switching;
    // 数值与单位之间不留空格：顶栏一行窄，`16ms` 才不挤。
    let text = if switching {
        "切换中".to_string()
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
    let close_btn = format!(
        "<a class=\"gear cell-close\" id=\"__pocket_cell_close\" href=\"{}\" title=\"关闭分区\" aria-label=\"关闭分区\" aria-disabled=\"true\">\
<svg width=\"15\" height=\"15\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" \
stroke-width=\"1.7\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M6 6l12 12M18 6L6 18\"/></svg></a>",
        format!("dshpocket://close-cell?label={}", esc_attr(cell_label)),
    );

    let html = format!(
        "<div class=\"pbl\">\
<button class=\"gear\" id=\"__pocket_drawer_btn\" type=\"button\" title=\"工作区\" aria-label=\"工作区\">{drawer}</button>\
<button class=\"gear\" id=\"__pocket_menu\" type=\"button\" title=\"侧边栏\" aria-label=\"侧边栏\">{menu}</button></div>\
{live}\
<div class=\"pbr\">\
{close}\
<button class=\"gear\" id=\"__pocket_right\" type=\"button\" title=\"右侧栏\" aria-label=\"右侧栏\">{panel}</button></div>",
        drawer = drawer_icon,
        menu = menu,
        panel = panel,
        live = live,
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
    // 安卓上顶栏、底栏、抽屉都由原生 View 画（`docs/方案/2026-11-15-安卓原生化壳.md`）。
    // 注入的这一套仍然要打过去——桌面端靠它，而且删掉它等于重写一遍注入脚本与十几条
    // Rust 断言；所以在安卓上只是「打过去但藏起来」，加一层 CSS 比删代码风险低得多。
    let css_lit = serde_json::to_string(&format!("{BAR_CSS}\n{REMOTE_FACADE_CSS}{NATIVE_SHELL_CSS}"))
        .unwrap_or_else(|_| "\"\"".into());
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
    let facade = REMOTE_FACADE_JS
        .replace("__UPDATE_INFO__", &update_lit)
        .replace("__LINKS__", &links_lit)
        .replace("__SESSIONS__", &sessions_lit)
        // 产物下载路径由壳注入（与 lib/artifacts.mjs 的 FILE_DOWNLOAD_PATH 同源）：
        // 立面拼下载链接时只读这个值，避免 Rust/JS 两处路径字面量漂移。
        .replace("__FILE_DOWNLOAD_PATH__", FILE_DOWNLOAD_PATH)
        // 品牌 mark 是随 App 打包的静态资源（构建期从 dsh-claude-style 裁好）：
        // 抽屉在远程页里，跨插件拉图要过鉴权，实测 401，所以只能内联进来。
        .replace("__BRANDS__", BRAND_MARKS)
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
        .replace("__PIN__", &pin_lit)
        .replace("__DESKTOP__", if cfg!(desktop) { "true" } else { "false" })
        .replace("__CELL__", if cell_label.is_empty() { "false" } else { "true" })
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
      if (!clickLabel(['收起右侧边栏', '收起右侧栏'])) {
        // 兜底：它结构上就是个遮罩，Esc 是这类浮层的通用关闭手势。
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      }
    } else if (!clickLabel(['打开右侧边栏', '展开右侧栏'])) {
      // 打开那颗没找到时，仍试一次收起那颗：有的布局只有一颗开关按钮。
      clickLabel(['收起右侧边栏', '收起右侧栏']);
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
    else if (!tTotal && !aTotal) note = '任务 0·' + String(data.sessionId || sid || '').slice(-6);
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
      liveTodo.textContent = '任务 ' + (tDone ? tDone + '/' + tTotal : String(tTotal));
    } else {
      liveTodo.setAttribute('hidden', '');
    }
    if (aTotal) {
      liveAgent.removeAttribute('hidden');
      liveAgent.textContent = '子代理 ' + (aRun ? aRun + '/' + aTotal : String(aTotal));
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
#__pocket_bar,#__pocket_top,#__pocket_drawer,#__pocket_credits,.pd-sheet{--bar-bg:#f0eee6;--bar-solid:#f0eee6;--bar-ink:#141413;--bar-dim:#6f6b62;--bar-line:#e2ddd0;--bar-lan:#3f7a5a;--bar-wan:#a06f2c;--bar-relay:#3d6b9e;--bar-tailcat:#6a5acd;--bar-off:#a8493a;--bar-clay:#d97757;--bar-wash:rgba(217,119,87,.24);--bar-current:rgba(20,20,19,.05);--bar-rail:56px;--bar-hit:38px}
@media (prefers-color-scheme:dark){#__pocket_bar,#__pocket_top,#__pocket_drawer,#__pocket_credits,.pd-sheet{--bar-bg:#262624;--bar-solid:#262624;--bar-ink:#f5f4ef;--bar-dim:#a9a69b;--bar-line:#3a3a36;--bar-lan:#7fb894;--bar-wan:#d9ac6d;--bar-relay:#82aede;--bar-tailcat:#a99cf0;--bar-off:#e0938a;--bar-clay:#e08a67;--bar-wash:rgba(224,138,103,.24);--bar-current:rgba(245,244,239,.07)}}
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

/* 左上角那颗是 DSH 自带的侧边栏开关，位置压在系统状态栏底下（真机 y≈11px）：
   手指够不到，还一直挡着会话标题。底栏最左已经有同功能入口（更顺拇指、永远够得着），
   手机端就把这颗藏掉。抽屉里那颗（_sidebarCol 内的 toggle）是抽屉自己的关闭按钮，
   不能连带藏；桌面窗口也还要用它开关侧栏，所以按 data-pocket-desktop 排除出去。 */
html:not([data-pocket-desktop]) [data-mobile-nav="frame"] > [class*="_leadingSeat"]{display:none!important}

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

:root{--bar-rail:56px;--pocket-bar-h:calc(40px + env(safe-area-inset-bottom,0px))}
"#;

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
html.pd-open body > *{transform:none!important}
/* 原生抽屉是覆盖层，另画在 WebView 之外：页面骨架一旦按 pd-dock 垫出 --pd-w，
   那一条内边距就是纯空白（抽屉本体已 display:none）。真机横屏左侧 320px 白条即此。
   原生壳开关抽屉只调 __pocketDrawer.sync()，不摘 pd-dock 类，所以这里必须归零。 */
html.pd-dock [data-mobile-nav="frame"],html.pd-dock *:has(> [data-shell-overlay]){padding-left:0!important}
"#;

#[cfg(not(mobile))]
const NATIVE_SHELL_CSS: &str = "";

/// 安卓上是空的常量，桌面端不用；加这个只为让 `eval` 的调用点两边都能编译。
#[cfg(not(mobile))]
const NATIVE_SHELL_LOCAL_JS: &str = "";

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
/* 离线横幅：机器行下方的红字淡底条，说明「现在连不上、下面是上次缓存」。 */
.pd-err{margin:2px 14px 6px;padding:7px 10px;border-radius:7px;color:var(--bar-off);background:color-mix(in srgb,var(--bar-off) 12%,transparent);font-size:12.5px;line-height:1.5;overflow-wrap:anywhere}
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
/* 宿主自己的会话标题与我们注入的顶栏重复：手机上一行只留它的按钮，标题让位。
   只认手机壳（data-mobile-nav="frame"），桌面版标题栏是它自己的信息架构，不动。 */
[data-mobile-nav="frame"] [class*="_titleCluster"]{display:none!important}
[data-mobile-nav="frame"] [class*="_titleRow"]{padding-inline-start:0!important;justify-content:flex-end;gap:0}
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
// ---------- 远程页 App 立面：工作区抽屉 ----------
(function () {
  if (document.getElementById('__pocket_drawer')) return;

  var mask = document.createElement('div');
  mask.id = '__pocket_mask';
  document.documentElement.appendChild(mask);
  // 壳在注入这段脚本之前就给桌面窗口的 <html> 打了 data-pocket-desktop="1"。
  // 桌面端不挂「点外面关」的透明命中层：窗口天然横屏，用户在 DSH 视窗里
  // 点一下（选中文字、点输入框）是常事，不该因此把抽屉收掉。
  var DESKTOP_NO_MASK = document.documentElement.getAttribute('data-pocket-desktop') === '1';

  var drawer = document.createElement('aside');
  drawer.id = '__pocket_drawer';
  drawer.setAttribute('aria-label', '工作区');
  drawer.setAttribute('aria-hidden', 'true');
  // 三级结构从上到下：电脑列表（Rust 生成，含别的机器地址）→ 工作区/会话 → 底部入口。
  // 底部只有一颗齿轮：设置是导航链接，不是命令——壳能拦自定义协议/认出 app 页的查询串，
  // 远程页拿不到 App 的内部状态，所以「跳转」这件事只能交给壳。
  // 添加电脑不在这里：那是设置页里的动作，抽屉只负责切换与跳转。
  // 抽屉不设标题栏：列表本身就是内容，「工作区 / 刷新 / 关闭」那条既占高度又和下面的机器行重复。
  // 刷新收到底部图标组里，关闭靠点正文、左缘右滑回、Android 返回键。
  drawer.innerHTML = '<div class="pd-body"></div>'
    + '<div class="pd-foot">'
    // 版本号在远程页只做展示：点它去本地页查更新等于「点了就跳走」，
    // 用户要的是「有没有更新」当场答复，而远程页没有查更新的能力。
    + '<button type="button" class="pd-foot-ver" data-pd="update" aria-label="检查更新">__APP_VERSION__</button>'
    + '<button type="button" class="pd-foot-btn" data-pd="refresh" aria-label="刷新" title="刷新">'
    + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">'
    + '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3.2v5.6h-5.6"/>'
    + '</svg>'
    + '</button>'
    + '<a class="pd-foot-btn" data-pd="settings" href="__APP_SETTINGS__" aria-label="设置" title="设置">'
    // 滑杆图标而不是齿轮：19px 下齿轮的齿太小，栅格化后糊成一团；三条横线加两个滑钮在小尺寸最清楚。
    + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">'
    + '<path d="M4 8h7"/><path d="M17 8h3"/><circle cx="14" cy="8" r="2.1"/>'
    + '<path d="M4 16h3"/><path d="M13 16h7"/><circle cx="10" cy="16" r="2.1"/>'
    + '</svg>'
    + '</a>'
    + '</div>';
  document.documentElement.appendChild(drawer);

  var list = drawer.querySelector('.pd-body');
  var isOpen = false;
  // 横屏停靠态：抽屉固定在左边、正文收窄让位；竖屏仍是推送式。
  var docked = false;
  // 两份数据都由壳注入：LINKS = 每台电脑的名字/延迟/可点地址，SNAPSHOT = 所有电脑的会话。
  // 远程页自己只读得到「这台机器」的会话，别台要连过去才知道——分组需要全局视角，
  // 只有壳有。会话有变化由壳 eval 补推 window.__pocketSessions，setter 接住即刻重画。
  var LINKS = __LINKS__;
  var SNAPSHOT = __SESSIONS__;
  // 壳算出新快照后用 eval 写 window.__pocketSessions：远程页没有 Tauri IPC，
  // 这是把多机聚合结果送进这一页的唯一通道。setter 接住立刻重画，不用等整页重载。
  Object.defineProperty(window, '__pocketSessions', {
    set: function (next) {
      if (!next) return;
      SNAPSHOT = next;
      if (isOpen) render();
    }
  });
  // 更新清单由壳取好注进来（清单服务器没有 CORS，页面自己 fetch 会被挡）。
  // 点版本号是纯本地判断：不跳页、不发请求，结论当场显示。
  var UPDATE = __UPDATE_INFO__;
  // 壳取到清单后会用 eval 补写 window.__pocketUpdate：App 刚起来就打开页面时，
  // 注入那一刻的 UPDATE 还是 null。
  function updateInfo() { return window.__pocketUpdate || UPDATE; }
  var VERSION = '__APP_VERSION__';
  // 更新下载要回 App 自己的页面做：清单校验走 Rust 的 fetch_text，安装包交给
  // open_external（Android 上是 ACTION_VIEW → 系统下载器），远程页两样都拿不到。
  // 桌面端这里是 dshpocket://update，手机端是本地页的 ?pocket_view=update。
  var APP_UPDATE = __APP_UPDATE__;
  // 模型品牌图标：构建期从 dsh-claude-style 的 Lobe mark 裁出来、随 App 打包。
  // 抽屉跑在远程页里，跨插件去拉图要过鉴权（实测 401），只能内联进来。
  var BRANDS = __BRANDS__;

  function text(tag, cls, value) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (value !== undefined) el.textContent = value;
    return el;
  }

  // 行内模型标签：品牌图标已经说明厂商，名字里那段前缀省掉，给标题腾宽度。
  // deepseek-v4.1-flash → v4.1-flash。全名不丢——会话行 title 仍带 model.model。
  function shortModel(name, brand) {
    if (!name) return '';
    var mark = BRANDS[brand] || {};
    var word = String(mark.word || '').toLowerCase();
    if (word && name.toLowerCase().indexOf(word) === 0) {
      var rest = name.slice(word.length).replace(/^[-_.\s]+/, '');
      if (rest) return rest;
    }
    return name;
  }

  function openSession(id) {
    if (!id) return;
    // 横屏停靠时抽屉不收：它就是电脑端那条左栏，切会话不该把布局弹回去。
    if (!docked) closeDrawer();
    try {
      if (typeof window.__dshPocketOpenSession === 'function') { window.__dshPocketOpenSession(id); return; }
    } catch (e) {}
    // 没有桥接函数（旧插件）时，退到点页面上同 id 的会话行。
    var rows = document.querySelectorAll('[data-session-id]');
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].getAttribute('data-session-id') === id) { rows[i].click(); return; }
    }
  }

  // 切到别台电脑是整页导航：旧远程页 → 本地页 → 目标 DSH 页，中间会露出
  // 「上一台电脑的最后画面」和本地页的会话列表。导航前先盖一层不透明的过渡层，
  // 把旧画面的残影挡住；三段文档各自盖一层同款，看起来就是连续的一块。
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
      }
      c.textContent = '正在切到「' + (name || '另一台电脑') + '」…';
      c.style.display = 'flex';
    } catch (e) {}
  }

  /** 别台电脑的会话：桌面端把会话 id 捎在切换链接上，壳切过去后再点开它。 */
  function otherHref(m, sid) {
    if (!m.href) return '';
    if (m.href.indexOf('dshpocket://') === 0) return m.href + '&session=' + encodeURIComponent(sid);
    // 手机端：壳的入口是本地页，会话 id 用壳认的参数名捎过去。
    if (m.href.indexOf('pocket_server=') >= 0) return m.href + '&pocket_session=' + encodeURIComponent(sid);
    return m.href;
  }

  function platformClass(platform) {
    if (platform === 'darwin') return 'mac';
    if (platform === 'win32') return 'win';
    if (platform === 'linux') return 'linux';
    return 'unknown';
  }

  // 机器行只显示**当前正在走**那条线的延迟：以前内网、公网各画一行带绿点，
  // 用户得自己在两条读数里猜「现在走哪条」，而切网时两行都是旧读数。
  // 切网中写「切换中」——那才是此刻真实发生的事，旧数字留着会骗人。
  function lineEl(m) {
    var label = m.lineLabel || '';
    var switching = m.switching === true;
    var ms = Number(m.ms) > 0 ? Number(m.ms) : 0;
    var on = !!label && ms > 0 && !switching;
    var row = text('span', 'ln ' + (switching ? 'switching' : on ? tone(m) : 'off'));
    row.appendChild(text('span', 'lbl', label || '线路'));
    row.appendChild(text('span', 'v', switching ? '切换中' : on ? ms + 'ms' : '—'));
    return row;
  }

  // 线路配色按名字选：lan 绿、relay 蓝、tailcat 紫，与底栏、诊断面板同一套。
  function tone(m) {
    var name = m.lineLabel || '';
    if (name === '内网') return 'lan';
    if (name === '中转') return 'relay';
    if (name === 'Tailcat') return 'tailcat';
    return 'off';
  }

  // 当前正在看的那条会话：实现在底栏那段（pocketCurrentSession），这里只转发。
  // 抽屉高亮与底栏计数认的必须是同一条，两份实现就会各错各的。
  function currentSessionId() {
    return pocketCurrentSession();
  }

  // 会话用的模型：品牌图标 + 模型名。图标认不出就退回首字母色块——
  // 这一行必须画得出东西，否则行高会在「有模型 / 没模型」之间跳。
  function modelLine(model) {
    if (!model || !model.model) return null;
    var row = text('span', 'model');
    var mark = BRANDS[model.brand];
    var badge = text('span', 'mk');
    if (mark) {
      // 这些 SVG 是随包打进来的静态资源，不含用户输入，没有注入面。
      badge.innerHTML = '<svg viewBox="' + mark.viewBox.join(' ') + '" width="12" height="12">' + mark.svg + '</svg>';
    } else {
      badge.textContent = model.mark || '?';
      if (model.color) badge.style.color = model.color;
    }
    row.appendChild(badge);
    row.appendChild(text('span', 'mname', shortModel(model.model, model.brand)));
    return row;
  }

  function sessionRow(m, s) {
    var row = text('button', 'pd-s' + (s.running ? ' running' : '') + (m.cur && s.id === currentSessionId() ? ' cur' : ''));
    row.type = 'button';
    // 没有标题的会话叫「新会话」：拿工作区名顶会让同一个目录下几条会话看起来一模一样。
    var label = s.untitled ? '新会话' : (s.displayTitle || s.title || '未命名会话');
    row.title = s.model ? label + ' · ' + s.model.model : label;
    var dot = text('span', 'sdot');
    // 内联圆角是第二道保险：宿主若有更强的规则压下来，这一句仍然把它按回正圆。
    dot.style.borderRadius = '50%';
    row.appendChild(dot);
    var body = text('span', 'body');
    body.appendChild(text('span', 't', label));
    var model = modelLine(s.model);
    if (model) body.appendChild(model);
    row.appendChild(body);
    row.addEventListener('click', function () {
      if (m.cur) { openSession(s.id); return; }
      // 这台电脑现在不通：没有可点的地址，点了也只会跳到打不通的地方
      //（或落到别人家的密码页）。保持不动，让抽屉里的原因说话。
      var href = otherHref(m, s.id);
      if (href) {
        if (!docked) closeDrawer();
        coverForSwitch(m.name);
        location.href = href;
      }
    });
    return row;
  }

  // 折叠起来的工作区（项目）：键是「电脑 id|工作区」，存在 sessionStorage——
  // 同一个页面里关掉抽屉再开还认得，换机器时才从空的一屏重新开始。
  var FOLD = (function () {
    try {
      var list = JSON.parse(sessionStorage.getItem('pd-ws-fold') || '[]') || [];
      var map = {};
      for (var i = 0; i < list.length; i++) map[list[i]] = true;
      return map;
    } catch (e) { return {}; }
  })();
  var saveFoldTimer = 0;
  function scheduleSaveFold() {
    clearTimeout(saveFoldTimer);
    saveFoldTimer = setTimeout(function () { saveFold(); }, 150);
  }
  function saveFold() {
    try {
      var list = [];
      for (var k in FOLD) if (FOLD[k]) list.push(k);
      sessionStorage.setItem('pd-ws-fold', JSON.stringify(list));
    } catch (e) { /* 隐私模式写不进去，折叠只在这次开抽屉里有效 */ }
  }
  // 只取会改变画面的几样：整包 SNAPSHOT 里的 at 每轮都变，算进去「变了才画」就恒真。
  function pdSig() {
    return JSON.stringify([
      LINKS,
      (SNAPSHOT && SNAPSHOT.servers) || [],
      currentSessionId(),
      Object.keys(FOLD).filter(function (k) { return FOLD[k]; }).sort()
    ]);
  }
  var pdSigCache = '';
  function toggleFold(key, row, box) {
    if (!key) return;
    var folded = !FOLD[key];
    if (folded) FOLD[key] = true; else delete FOLD[key];
    if (row) {
      row.className = 'pd-ws' + (folded ? ' fold' : '');
      row.setAttribute('aria-expanded', folded ? 'false' : 'true');
    }
    if (box) box.className = 'pd-sess' + (folded ? ' fold' : '');
    pdSigCache = pdSig();
    scheduleSaveFold();
  }

  function render() {
    var sig = pdSig();
    if (sig === pdSigCache && list.firstChild) return;
    pdSigCache = sig;
    var frag = document.createDocumentFragment();
    // 重画后把滚动条拉回顶部：抽屉是复用的元素，滚到中途关掉再打开，
    // 上次的位置会留着，第一台电脑的机器行就被推到看不见的地方。
    list.scrollTop = 0;
    var byId = {};
    var snaps = (SNAPSHOT && SNAPSHOT.servers) || [];
    for (var i = 0; i < snaps.length; i++) byId[snaps[i].id] = snaps[i];
    var any = false;
    // 当前打开的那条会话：空白会话只留这一条（见下面的过滤）。
    var curSession = currentSessionId();

    for (var k = 0; k < LINKS.length; k++) {
      var m = LINKS[k] || {};
      var snap = byId[m.id] || {};
      // 离线回填：列表继续画，但压暗并保留横幅，明确「这是上次读到的」。
      var stale = !!(snap && snap.stale);
      var group = text('div', 'pd-g' + (m.online ? ' on' : '') + (stale ? ' stale' : ''));
      // 机器行：当前这台点了只收抽屉；别的电脑整行可点（切换线路/换机器）。
      var head;
      var offline = !m.href;
      if (!m.cur && m.href) {
        head = document.createElement('a');
        head.className = 'pd-m';
        head.href = m.href;
        // 机器名按当前这一台捕获：循环是 for(var k)，直接在闭包里读 m.name 会拿到最后一台。
        (function (label) {
          head.addEventListener('click', function () {
            if (!docked) closeDrawer();
            coverForSwitch(label);
          });
        })(m.name || m.id || '');
      } else {
        head = text('div', 'pd-m' + (m.cur ? ' cur' : '') + (offline ? ' off' : ''));
      }
      head.appendChild(text('span', 'pf ' + platformClass(m.platform)));
      head.appendChild(text('span', 'mt', m.name || m.id || ''));
      var meta = text('span', 'mm');
      meta.appendChild(lineEl(m));
      head.appendChild(meta);
      group.appendChild(head);

      // 离线不等于没有会话：上轮的项目与会话继续画，故障只写在机器下方这条横幅里。
      // 缓存生效后 shown 会大于 0，只靠 pd-empty 的话旧内容会被静默当成当前状态。
      if (snap && snap.online === false) {
        group.appendChild(text('div', 'pd-err', snap.error || '这台电脑现在连不上'));
      }

      var workspaces = (snap && snap.workspaces) || [];
      var shown = 0;
      for (var j = 0; j < workspaces.length; j++) {
        var ws = workspaces[j] || {};
        var all = ws.sessions || [];
        // 空白会话（还没发过一句）只在它就是当前打开的那条时出现：
        // 和宿主的 sessionVisible 一致。否则同一个目录下会堆出一片一模一样的新会话。
        var sessions = [];
        for (var v = 0; v < all.length; v++) {
          var one = all[v] || {};
          if (one.blank && one.id !== curSession) continue;
          sessions.push(one);
        }
        if (!sessions.length) continue;
        shown += sessions.length;
        var wsKey = (m.id || '') + '|' + (ws.id || ws.path || ws.title || String(j));
        var folded = FOLD[wsKey] === true;
        var wsRow = text('div', 'pd-ws' + (folded ? ' fold' : ''));
        wsRow.setAttribute('role', 'button');
        wsRow.setAttribute('aria-expanded', folded ? 'false' : 'true');
        wsRow.appendChild(text('span', 'car'));
        wsRow.appendChild(text('span', 'name', ws.title || ws.path || '未命名工作区'));
        wsRow.appendChild(text('span', 'n', String(sessions.length)));
        var box = text('div', 'pd-sess' + (folded ? ' fold' : ''));
        wsRow.addEventListener('click', function (key, row, box) {
          return function () { toggleFold(key, row, box); };
        }(wsKey, wsRow, box));
        group.appendChild(wsRow);
        // 折叠只切容器：会话行始终建好，收起时由 .pd-sess.fold 整块隐藏，
        // 计数仍留在工作区那一行上，免得「折叠」看起来像「会话没了」。
        for (var q = 0; q < sessions.length; q++) box.appendChild(sessionRow(m, sessions[q]));
        group.appendChild(box);
      }
      if (!shown) {
        // 离线且缓存也是空的：横幅已经说过故障，这里只补一句「上次也没读到」。
        var why = snap && snap.online === false
          ? '上次也没有读到会话'
          : (snap && snap.online ? '这台电脑还没有会话' : '这台电脑现在连不上');
        group.appendChild(text('div', 'pd-empty', why));
      }
      any = true;
      frag.appendChild(group);
    }
    if (!any) frag.appendChild(text('div', 'pd-empty', '还没有添加电脑'));
    list.replaceChildren(frag);
  }

  /** 刷新只重取当前这台（同源）；别的电脑由壳 eval 补推，不用等下一轮注入。
   *  插件原始快照只有 workspaces/host，没有壳 entry 的 id/online。整块替换会让
   *  byId[m.id] 落空、render 判 !online，把整台机器塌成「这台电脑现在连不上」。
   *  这里只把会话数据合回当前那台，保留 id/online 等壳字段。 */
  function loadSessions() {
    var curId = '';
    for (var i = 0; i < LINKS.length; i++) if (LINKS[i].cur) curId = LINKS[i].id;
    if (!curId) { render(); return; }
    fetch('/__dsh-pocket/sessions', { cache: 'no-store', headers: { accept: 'application/json' } })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        var servers = (SNAPSHOT && SNAPSHOT.servers) || [];
        for (var i = 0; i < servers.length; i++) {
          if (servers[i].id === curId) {
            servers[i].workspaces = data.workspaces;
            if (data.host) servers[i].host = data.host;
            break;
          }
        }
        render();
      })
      .catch(function () { render(); });
  }

  // 竖屏是推送式：打开时给根元素加 pd-open，CSS 把正文与顶底栏一起右移。
  // 横屏是停靠式：加 pd-dock，抽屉直接停在左边，正文收窄让位（不推开、不盖遮罩）。
  // Android 的系统返回手势由原生 Activity 接管：抽屉开着时返回先收抽屉，而不是退页面。
  // 桥只在 Android 宿主里存在，iOS/桌面照旧走 try/catch 兜住。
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
    // 两个抽屉互斥：右侧栏开着时拉开左侧，右侧必须先收，否则两层面板叠在一起。
    if (rOpen) closeRight();
    isOpen = true;
    // 停靠（正文收窄让位）只属于网页版：原生壳自己画覆盖式抽屉，页面再垫一条
    // 内边距就是白条，且壳关抽屉时不摘类，空白会一直留着。
    docked = isLand() && !nativeShell();
    drawer.classList.add('open');
    drawer.setAttribute('aria-hidden', 'false');
    if (docked) {
      // 停靠：没有遮罩、没有推送位移，正文只是让出左边一条宽度。
      mask.classList.remove('open');
      document.documentElement.classList.remove('pd-open');
      document.documentElement.classList.add('pd-dock');
    } else {
      document.documentElement.classList.remove('pd-dock');
      if (!DESKTOP_NO_MASK) mask.classList.add('open');
      document.documentElement.classList.add('pd-open');
    }
    tellNative(true);
    // 每次拉开都走一遍 render：当前会话说不好是抽屉关着时切过去的（点宿主侧栏、壳 eval
    // 跳转、底栏胶囊），只画首次那一帧会把 .cur 冻在旧那条上，看着就是「高亮不跟手」。
    // render 本身按签名幂等（pdSig 里已含 currentSessionId），没变化时只是一次字符串比较。
    render();
  }

  function closeDrawer() {
    isOpen = false;
    docked = false;
    drawer.classList.remove('open');
    mask.classList.remove('open');
    document.documentElement.classList.remove('pd-open');
    document.documentElement.classList.remove('pd-dock');
    drawer.setAttribute('aria-hidden', 'true');
    tellNative(false);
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
  drawer.addEventListener('click', function (ev) {
    var hit = ev.target && ev.target.closest ? ev.target.closest('[data-pd]') : null;
    if (!hit) return;
    var kind = hit.getAttribute('data-pd');
    if (kind === 'refresh') { loadSessions(); return; }
    if (kind === 'update') { checkUpdate(); return; }
    closeDrawer();
  });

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
    card.appendChild(text('div', 'pd-sheet-title', '发现新版本'));
    card.appendChild(text('div', 'pd-sheet-ver', '当前 ' + VERSION + ' → 最新 ' + String(info.version)));
    card.appendChild(text('div', 'pd-sheet-notes', info.notes ? String(info.notes) : '这次的更新清单里没有写变更说明。'));
    var row = text('div', 'pd-sheet-actions');
    var later = text('button', 'pd-sheet-later', '稍后');
    later.type = 'button';
    later.addEventListener('click', function () { sheet.remove(); });
    row.appendChild(later);
    if (file && file.url) {
      var go = text('button', 'pd-sheet-go', '立即更新');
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
      row.appendChild(text('div', 'pd-sheet-hint', '清单里没有这一端的安装包'));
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
    flashVer('正在检查更新…');
    if (waitTimer) clearTimeout(waitTimer);
    var waited = 0;
    var step = function () {
      var hit = newerInfo();
      if (hit) { waitTimer = 0; markShown(hit.version); showUpdate(hit); return; }
      waited += 700;
      if (waited >= 9000) { waitTimer = 0; flashVer('已是最新版本'); return; }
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
  // 数据只读 dsh-connect-credits 自己写在 window.__DCC_CREDITS__ 上的结构化快照
  // （它每次渲染都刷新一次，带 at 时间戳）。这里不重拉任何接口：积分要过宿主同源鉴权、
  // 还有账号级的限流语义，自己再算一遍必然和宿主面板对不上。
  // 面板开着时每 2 秒比一次 at，变了就重画；关掉就停表，不留定时器。
  // 面板自己的状态只留两样：开着没有、以及积分快照的签名。拖动与阈值都在上面
  // 那套共用控制器里，这里不再存第二份拖动状态。
  var RD_CREDITS_MS = 2000;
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
  aHead.appendChild(text('span', 'pr-stitle', '会话产物'));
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
  rCreditsHead.appendChild(text('span', 'pr-stitle', '积分'));
  var rCreditsTime = text('span', 'pr-time');
  rCreditsHead.appendChild(rCreditsTime);
  var rCreditsCount = text('span', 'pr-cnt');
  rCreditsHead.appendChild(rCreditsCount);
  rCredits.appendChild(rCreditsHead);
  var rCreditsBody = text('div', 'pr-cbody');
  rCredits.appendChild(rCreditsBody);
  rBody.appendChild(rCredits);

  /** 重建正文时先把两块同级章节挂回去：清 rBody 会把它们一起清掉。 */
  function resetBody() {
    rBody.textContent = '';
    rBody.appendChild(aBox);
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
    aCount.textContent = (cur && cur.error) ? '' : artifacts.length + ' 项';
    if (cur && cur.error) {
      var err = text('div', 'pa-empty', cur.error);
      aBox.appendChild(err);
      return;
    }
    if (!artifacts.length) {
      aBox.appendChild(text('div', 'pa-empty', '暂无产物'));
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
      link.textContent = a.name || a.path || '产物';
      row.appendChild(link);
      var meta = '';
      if (a.source === 'delivered') meta = '交付';
      else if (a.source === 'changed') meta = '改动' + (a.added || a.deleted ? ' +' + (a.added || 0) + ' −' + (a.deleted || 0) : '');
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
  function buildCredits(data) {
    var totals = data.totals || {};
    var groups = data.groups || [];
    rRows = { sum: [], groups: [] };
    rCreditsCount.textContent = groups.length + ' 渠道';
    rCreditsTime.textContent = data.at ? clockTime(data.at) : '';

    var sum = text('div', 'pr-sum');
    [['总积分', '总积分'], ['临期', '临期'], ['限流', '限流']].forEach(function (pair) {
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
      var note = accounts.length ? null : text('div', 'pr-note', '没有可显示的账号');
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
    if (!groups.length) rCreditsBody.appendChild(text('div', 'pr-note', '插件正在读取积分，稍等会自动刷新。'));
  }

  /** 骨架在、渠道数没变时只改文字。返回 false 表示得重建骨架。 */
  function patchCredits(data) {
    var groups = data.groups || [];
    if (rRows.groups.length !== groups.length) return false;
    var totals = data.totals || {};
    var sumText = [
      totals.hasCredits === false ? '—' : num(totals.credits),
      totals.expiringSoon ? num(totals.expiringSoon) : '—',
      totals.limited ? totals.limited + ' 个' : '—',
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
      setText(slot.name, g.name || '未命名渠道');
      setText(slot.sum, known ? num(groupSum) : '—');
      for (var bi = 0; bi < accounts.length; bi++) {
        var a = accounts[bi] || {};
        var r = slot.rows[bi];
        if (a.current) r.el.classList.add('cur'); else r.el.classList.remove('cur');
        setText(r.n, a.name || '账号');
        setText(r.lim, a.limit ? String(a.limit) : '');
        setText(r.ex, a.expiringSoon > 0 ? '临期 ' + num(a.expiringSoon) : '');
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
      var empty = text('div', 'pr-empty');
      empty.appendChild(document.createTextNode('还没有读到积分数据。'));
      empty.appendChild(document.createElement('br'));
      empty.appendChild(document.createTextNode('这台机器没装 dsh-connect-credits，或者插件还没加载完。'));
      rCreditsBody.appendChild(empty);
      return;
    }
    // 滚动期间这一拍直接跳过：2 秒一次的重排叠在惯性滚动上，手感就是「卡」。
    if (Date.now() - rScrollAt < R_SCROLL_HOLD_MS) return;
    var at = data.at || 0;
    var sig = at + '|' + (data.status || '');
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
      btn.setAttribute('aria-label', on ? '切换到竖屏' : '切换到横屏');
      btn.title = on
        ? '横屏模式（电脑版页面）：点此切回竖屏'
        : '竖屏模式：点此切横屏并使用电脑版页面';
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

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(shared.clone())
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
            overview_close,
            probe_now,
            apply_webview_probe,
            sessions_refresh, notify_set, notify_set_kind,
            open_session,
            set_lan_capable,
            notify_network_changed,
            set_polling_paused,
            show_main,
            app_version,
            app_platform,
            fetch_text,
            pocket_fetch_stream,
            open_external,
            embed_proxy_state,
            set_loopback_panel,
            get_view_mode,
            set_view_mode
        ])
        .setup({
            let shared = shared.clone();
            move |app| {
                // 安卓原生壳要能反查后端：地址簿、线路状态、会话快照都从这条桥取。
                native_log::install_panic_hook();
                native_log::attach(app.handle());
                native_bridge::install(app.handle().clone(), shared.clone());
                let servers = load_servers(app.handle());
                // 会话缓存与地址簿同目录：重启后第一轮探测即使全失败，抽屉也能画出上次的项目。
                let session_cache = load_sessions_cache(app.handle());
                {
                    let mut st = shared.lock().unwrap();
                    st.servers = servers;
                    st.session_cache = session_cache;
                }
                // 先把每台机器的反代起好（拿到实际端口），面板静态服务再挑一个空位。
                let machines = shared.lock().unwrap().servers.clone();
                embed_proxy::sync(app.handle(), &machines);
                // dev 下前端在 vite，打包资源可能是旧的：面板仍留 tauri.localhost，
                // 嵌入照旧直连；只有真正的打包产物才搬。
                if !cfg!(debug_assertions) && load_settings(app.handle()).loopback_panel {
                    if embed_proxy::start_panel(app.handle().clone()).is_none() {
                        eprintln!("面板静态服务端口分配失败，本次留在本地页");
                    }
                }
                spawn_watcher(app.handle().clone(), shared.clone());
                spawn_sessions_sync(app.handle().clone(), shared.clone());
                spawn_sessions_subscribers(shared.clone());
                spawn_artifacts_sync(app.handle().clone(), shared.clone());
                spawn_artifacts_subscribers(shared.clone());
                spawn_update_check(app.handle().clone(), shared.clone());
                // 窗口是 visible:false 起的（避免白闪），正常由前端 ready 后调 show_main。
                // 前端脚本一旦崩了没人调，窗口就永远不出现 —— 兜底 4 秒后强制显示。
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(4));
                    if let Some(w) = handle.get_window("main") {
                        if !w.is_visible().unwrap_or(true) {
                            let _ = w.show();
                        }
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
            if embed_proxy::is_panel_url(&url) {
                return; // 搬到 127.0.0.1 的面板页也是自己的页面，抽屉由前端自己画
            }
            let app = webview.app_handle().clone();
            let shared = app.state::<Shared>().inner().clone();
            // 先补内建、再画底栏：顺序不能反，底栏脚本本身也可能用到新内建。
            let _ = webview.eval(POLYFILL_JS);
            inject_bar(&app, &shared, webview);
            // 抽屉点了「这台机器的某个会话」，但页面刚加载完：补上这一跳。
            // 全览会同时加载多个格子，每格按 label 认自己那条；全览格要跨握手
            // 过渡页的第二跳继续补跳（见 session_for_page_load），不能一次消费掉。
            // 页面的 load 事件到了：JS 与插件 bundle 已经下载并执行完，「Loading plugins…」
            // 之后的等待全在宿主自己那边。进度层到这一步就能说清楚还差什么。
            report_open_progress(&app, "boot", "页面已加载，正在等插件就绪…");
            let (sid, ws) = {
                let mut st = shared.lock().unwrap();
                let label = webview.label().to_string();
                let sid = session_for_page_load(&mut st, &label);
                let ws = if sid.is_some() { peek_pending_workspace(&st, &label).to_string() } else { String::new() };
                (sid, ws)
            };
            if let Some(sid) = sid {
                // 抽屉加号排的待办带前缀：补建新会话，而不是切到既有会话。
                if let Some(wid) = sid.strip_prefix(PENDING_NEW_SESSION_PREFIX) {
                    report_open_progress(&app, "open", "正在新建会话…");
                    let _ = webview.eval(&new_session_js(wid));
                } else {
                    report_open_progress(&app, "open", "正在点开会话…");
                    let _ = webview.eval(&open_session_js(&sid, &ws));
                }
            } else {
                // 没有待办会话（直接打开某台电脑的首页）：页面已经到了，进度层该撤。
                report_open_progress(&app, "done", "页面已打开");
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
                        let st = shared.lock().unwrap();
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

mod tests {
    use super::*;

    // ---------- 视图模式：模式白名单 + 老配置回落（步骤D，先红后绿） ----------

    /// 模式只认 native / web。settings.json 被手改坏、桥传了意外值，
    /// 归一到 web 而不是让 App 起不来或停在半截状态。
    #[test]
    fn normalize_view_mode_accepts_only_native_and_web() {
        assert_eq!(normalize_view_mode("native"), "native");
        assert_eq!(normalize_view_mode("web"), "web");
        assert_eq!(normalize_view_mode(""), "web");
        assert_eq!(normalize_view_mode("NATIVE"), "web");
        assert_eq!(normalize_view_mode("garbage"), "web");
    }

    /// 老 settings.json 没有 viewMode 字段：serde default 必须让它回落 web。
    #[test]
    fn settings_deserialize_defaults_view_mode_to_web() {
        let s: Settings = serde_json::from_str(r#"{"loopbackPanel":true}"#).unwrap();
        assert_eq!(s.view_mode, "web", "老配置没有 viewMode 时要回落 web");
        let s2: Settings = serde_json::from_str(r#"{"viewMode":"native"}"#).unwrap();
        assert_eq!(s2.view_mode, "native");
    }

    // ---------- 会话全览：列宽网格 / 布局载荷 / 关闭判据（Task 3，先红后绿） ----------

    /// 网格的列边界要吃 overview_edges：拖宽第一列后，同列的格子 x/w 跟着变。
    #[test]
    fn overview_grid_bounds_with_edges_respects_column_widths() {
        let equal = grid_bounds_with_edges(1200.0, 800.0, 6, &[1.0 / 3.0, 2.0 / 3.0], 10.0);
        assert_eq!(equal.len(), 6);
        // 等分时三列各 400；把第一条边界拖到 0.5，第一列变 600、后两列各 300。
        let dragged = grid_bounds_with_edges(1200.0, 800.0, 6, &[0.5, 0.75], 10.0);
        assert!(dragged[0].2 > equal[0].2, "第一列被拖宽后应变宽");
        assert!(dragged[3].2 > equal[3].2, "同列第二行也要跟着变宽");
        // 第 2 列起点 ≈ 0.5*1200 + 缝/2
        assert!((dragged[1].0 - 605.0).abs() < 1.0, "第二列起点按新边界算");
        for (x, y, w, h) in &dragged {
            assert!(*x >= 0.0 && *y >= 0.0 && *x + *w <= 1200.001 && *y + *h <= 800.001);
        }
    }

    /// 布局载荷要带 cols/rows，且 edges 按列数归一化（坏数据回落等分）。
    #[test]
    fn overview_layout_payload_reports_shape_and_normalized_edges() {
        let labels: Vec<String> = (0..6).map(|i| format!("pocket-ov-s1-lan-{i:016x}")).collect();
        let p = overview_layout_payload(&labels, &[0.5, 0.75]);
        assert_eq!(p["cols"], 3);
        assert_eq!(p["rows"], 2);
        assert_eq!(p["labels"].as_array().unwrap().len(), 6);
        assert_eq!(p["edges"].as_array().unwrap().len(), 2, "3 列只有 2 条边界");
        assert_eq!(p["gap"], SPLIT_GAP);
        let bad = overview_layout_payload(&labels, &[0.9, 0.1]);
        let edges = bad["edges"].as_array().unwrap();
        assert!(edges[0].as_f64().unwrap() < edges[1].as_f64().unwrap(), "坏边界回落成严格递增的等分");
    }

    /// 关闭判据：会话还在 running 就不许关；结束了（或快照里没有）才允许。
    #[test]
    fn overview_can_close_only_ended_cells() {
        let running = overview_cell("s1", "sess-a");
        assert!(!can_close_cell(&running, &sessions_fixture()), "sess-a 仍在进行中");
        let ended = overview_cell("s1", "sess-b");
        assert!(can_close_cell(&ended, &sessions_fixture()), "sess-b 已结束");
        assert!(can_close_cell(&running, &serde_json::json!({})), "快照空时别把格子锁死");
    }

    // ---------- 会话全览：网格 / 格子身份 / running 抽取（Task 1，先红后绿） ----------

    /// 自动网格按 sqrt 取列数：6 格是 3×2，1 格 1×1，0 格 (0,0)，12 格 4×3 不越界。
    #[test]
    fn overview_grid_shape_uses_sqrt_columns() {
        assert_eq!(grid_shape(0), (0, 0), "0 格不能产生 (1,0) 这种半截形状");
        assert_eq!(grid_shape(1), (1, 1));
        assert_eq!(grid_shape(2), (2, 1));
        assert_eq!(grid_shape(4), (2, 2));
        assert_eq!(grid_shape(6), (3, 2));
        assert_eq!(grid_shape(12), (4, 3));
        for n in 0..=12 {
            let (cols, rows) = grid_shape(n);
            assert!(cols.saturating_mul(rows) >= n, "格子装不下 {n} 个会话：{cols}x{rows}");
        }
    }

    /// 网格铺满且不越界：首格从 (0,0) 起，末格右/下边界不超窗口；
    /// 传入 NaN 也不能把布局带成 NaN（窗口 0 宽时曾出现）。
    #[test]
    fn overview_grid_bounds_fill_without_overflow() {
        let (cols, rows) = grid_shape(6);
        assert_eq!((cols, rows), (3, 2));
        let cells = grid_bounds(1200.0, 800.0, 6, 10.0);
        assert_eq!(cells.len(), 6);
        let (x0, y0, w0, h0) = cells[0];
        assert_eq!((x0, y0), (0.0, 0.0), "首个格子贴左上角");
        assert!(w0 > 0.0 && h0 > 0.0);
        for (x, y, w, h) in &cells {
            assert!(x.is_finite() && y.is_finite() && w.is_finite() && h.is_finite());
            assert!(*x >= 0.0 && *y >= 0.0);
            assert!(*x + *w <= 1200.0 + 0.001, "右边界越界：{}", *x + *w);
            assert!(*y + *h <= 800.0 + 0.001, "下边界越界：{}", *y + *h);
            assert!(*w >= 1.0 && *h >= 1.0, "极窄窗口也要留 1px");
        }
        // 单格铺满整窗，中间没有缝
        assert_eq!(grid_bounds(1000.0, 600.0, 1, 10.0), vec![(0.0, 0.0, 1000.0, 600.0)]);
        // 非有限宽高只允许产生有限值，不许把 NaN 传给 set_size
        for (x, y, w, h) in grid_bounds(f64::NAN, 800.0, 4, 10.0) {
            assert!(x.is_finite() && y.is_finite() && w.is_finite() && h.is_finite());
        }
    }

    /// 同一台机器上的两个进行中会话必须是两个不同 label；
    /// 全览 label 能被 is_overview_label 认出，且不与普通 view_label 撞型。
    #[test]
    fn overview_label_is_unique_per_session() {
        let a = overview_label("s1", "lan", "sess-running-1");
        let b = overview_label("s1", "lan", "sess-running-2");
        assert_ne!(a, b, "同机双会话不能共用一格");
        assert_eq!(a, overview_label("s1", "lan", "sess-running-1"), "label 必须稳定");
        assert!(is_overview_label(&a));
        assert!(is_overview_label(&b));
        assert!(!is_overview_label("pocket-s1-lan"), "普通分屏格不是全览格");
        assert!(!is_overview_label("main"), "主窗口不是全览格");
        // 换机器的同 sid 也要分开
        assert_ne!(a, overview_label("s2", "lan", "sess-running-1"));
    }

    fn sessions_fixture() -> serde_json::Value {
        serde_json::json!({
            "at": 1,
            "servers": [
                {
                    "id": "s1", "name": "W", "channel": "lan", "online": true,
                    "workspaces": [
                        { "id": "ws1", "title": "dsh-pocket", "sessions": [
                            { "id": "sess-a", "running": true, "displayTitle": "修 bug" },
                            { "id": "sess-b", "running": false, "displayTitle": "已结束" }
                        ]},
                        { "id": "ws2", "title": "other", "sessions": [
                            { "id": "sess-c", "running": true, "title": "没有 displayTitle" }
                        ]}
                    ]
                },
                { "id": "s2", "name": "M", "channel": "wan", "online": false,
                  "workspaces": [], "error": "离线" }
            ]
        })
    }

    /// running_cells 是「进行中」的唯一入口：只收 running===true、跳过离线机器，
    /// channel 与 title 跟对各自的机器/会话；这条不锁住，自动加格会把已结束的也拉回来。
    #[test]
    fn overview_running_cells_filters_ended_and_offline() {
        let cells = running_cells(&sessions_fixture());
        assert_eq!(cells.len(), 2, "两台工作区里只有 2 个进行中会话");
        assert_eq!(cells[0].server_id, "s1");
        assert_eq!(cells[0].channel, "lan");
        assert_eq!(cells[0].session_id, "sess-a");
        assert_eq!(cells[0].title, "修 bug");
        assert_eq!(cells[1].session_id, "sess-c");
        assert_eq!(cells[1].title, "没有 displayTitle", "缺 displayTitle 时退回 title");
        // 离线的 s2 不能凭空造格
        assert!(cells.iter().all(|c| c.server_id != "s2"));
        // 空/坏结构不炸
        assert!(running_cells(&serde_json::json!({})).is_empty());
        assert!(running_cells(&serde_json::json!(null)).is_empty());
    }

    // ---------- 会话全览：抽屉单次待办仍按 label 排队（Task 2，先红后绿） ----------

    fn overview_cell(server_id: &str, session_id: &str) -> OverviewCell {
        OverviewCell {
            server_id: server_id.to_string(),
            channel: "lan".to_string(),
            session_id: session_id.to_string(),
            title: "会话".to_string(),
        }
    }

    /// 多格同时加载时，pending 必须按 label 各存各的：取走 A 不能把 B 弄丢。
    #[test]
    fn overview_take_pending_is_per_label() {
        let a = overview_label("s1", "lan", "sess-a");
        let b = overview_label("s1", "lan", "sess-b");
        let mut st = AppState::default();
        st.pending_sessions.insert(a.clone(), "sess-a".to_string());
        st.pending_sessions.insert(b.clone(), "sess-b".to_string());
        assert_eq!(take_pending(&mut st, &a), Some("sess-a".to_string()));
        assert_eq!(st.pending_sessions.get(&a), None, "取完即删，避免 on_page_load 重复补跳");
        assert_eq!(take_pending(&mut st, &b), Some("sess-b".to_string()), "B 不能被 A 覆盖");
        assert_eq!(take_pending(&mut st, &a), None);
        assert!(st.pending_sessions.is_empty());
    }

    /// 不存在的 label 返回 None，且不能顺手清掉别人的待办。
    #[test]
    fn overview_take_pending_unknown_label_is_noop() {
        let a = overview_label("s1", "lan", "sess-a");
        let mut st = AppState::default();
        st.pending_sessions.insert(a.clone(), "sess-a".to_string());
        assert_eq!(take_pending(&mut st, "pocket-ov-nope"), None);
        assert_eq!(st.pending_sessions.get(&a).map(String::as_str), Some("sess-a"));
    }

    /// 回归（issue：新会话补格后最后两格打开同一个会话）：入口 URL 会先落一张
    /// 558 字节的握手过渡页（meta refresh），真正的 DSH 应用页是后续加载，两者都会触发
    /// on_page_load。全览格不能把「该打开哪条会话」当成一次性待办消费掉：每一次加载
    /// 都要按 label 回到 overview 表里读自己的那条，否则第二跳起每格都回落到默认会话。
    #[test]
    fn overview_session_survives_handshake_transition_page_load() {
        let a = overview_label("s1", "lan", "sess-a");
        let b = overview_label("s1", "lan", "sess-b");
        let mut st = AppState::default();
        st.overview = vec![
            overview_cell("s1", "sess-a"),
            overview_cell("s1", "sess-b"),
        ];
        // 第一跳：过渡页，没有 __dshPocketOpenSession、没有会话行，脚本静默失败。
        assert_eq!(session_for_page_load(&mut st, &a), Some("sess-a".to_string()));
        // 第二跳：真正的 DSH 页面，仍要补跳自己的会话。
        assert_eq!(
            session_for_page_load(&mut st, &a),
            Some("sess-a".to_string()),
            "过渡页不能把这一格的会话待办吃掉"
        );
        assert_eq!(
            session_for_page_load(&mut st, &b),
            Some("sess-b".to_string()),
            "每格只认自己的会话，不能都落到同一个"
        );
        // 退出全览后不再补跳。
        st.overview.clear();
        assert_eq!(session_for_page_load(&mut st, &a), None);
    }

    /// 普通机器页（抽屉点某台机器的某个会话）仍是一次性待办：取完即删，不重复补跳。
    #[test]
    fn ordinary_view_consumes_pending_once() {
        let label = view_label("s1", "lan");
        let mut st = AppState::default();
        st.pending_sessions
            .insert(label.clone(), "sess-x".to_string());
        assert_eq!(session_for_page_load(&mut st, &label), Some("sess-x".to_string()));
        assert_eq!(session_for_page_load(&mut st, &label), None);
    }

    /// pending_key 就是格子的 webview label：同机双会话不能撞 key。
    #[test]
    fn overview_pending_key_matches_label() {
        let a = overview_cell("s1", "sess-a");
        let b = overview_cell("s1", "sess-b");
        assert_eq!(pending_key(&a), overview_label("s1", "lan", "sess-a"));
        assert_ne!(pending_key(&a), pending_key(&b));
        assert_ne!(pending_key(&a), pending_key(&overview_cell("s2", "sess-a")));
    }

    // ---------- 会话全览：格子规划（Task 3，先红后绿） ----------

    fn many_running(n: usize) -> serde_json::Value {
        let sessions: Vec<serde_json::Value> = (0..n)
            .map(|i| serde_json::json!({ "id": format!("sess-{i}"), "running": true }))
            .collect();
        serde_json::json!({
            "servers": [{
                "id": "s1", "channel": "lan", "online": true,
                "workspaces": [{ "id": "ws1", "sessions": sessions }]
            }]
        })
    }

    /// 全览开着时每轮同步：只加不删。已有格顺序不动，新的 running 追加在后，
    /// 同机双会话各占一格；已结束的旧格仍留在原位（等用户手动关）。
    #[test]
    fn overview_plan_appends_new_running_and_keeps_ended() {
        let current = vec![overview_cell("s1", "sess-a")];
        let plan = plan_overview_cells(&current, &sessions_fixture(), &[], 12);
        let ids: Vec<&str> = plan.iter().map(|c| c.session_id.as_str()).collect();
        assert_eq!(ids, vec!["sess-a", "sess-c"], "保留已有顺序，追加新 running（同机双会话各一格）");
        // 已结束的旧格不被自动删
        let ended = vec![overview_cell("s1", "sess-b")];
        let plan = plan_overview_cells(&ended, &sessions_fixture(), &[], 12);
        assert!(plan.iter().any(|c| c.session_id == "sess-b"), "只加不删：结束的格子留着");
        assert!(plan.iter().any(|c| c.session_id == "sess-c"), "新 running 仍要加");
    }

    /// 用户关掉的格子记进 closed，之后每轮同步都不能再把它补回来，
    /// 否则「仅结束可关」会和「自动显示进行中」打架。
    #[test]
    fn overview_plan_skips_closed_cells() {
        let closed = vec![pending_key(&overview_cell("s1", "sess-a"))];
        let plan = plan_overview_cells(&[], &sessions_fixture(), &closed, 12);
        assert!(plan.iter().all(|c| c.session_id != "sess-a"), "已关闭的不再补");
        assert!(plan.iter().any(|c| c.session_id == "sess-c"), "别的 running 照常加");
        // 即使 closed 的格子还残留在 current 里，也要剔除
        let plan = plan_overview_cells(&[overview_cell("s1", "sess-a")], &sessions_fixture(), &closed, 12);
        assert!(plan.iter().all(|c| c.session_id != "sess-a"));
    }

    /// 上限：第 13 个 running 不进表，保护 WebView 数量。
    #[test]
    fn overview_plan_caps_at_max() {
        let plan = plan_overview_cells(&[], &many_running(13), &[], 12);
        assert_eq!(plan.len(), 12);
        assert!(plan.iter().all(|c| c.session_id != "sess-12"), "第 13 个被截掉");
        let plan = plan_overview_cells(&[], &many_running(13), &[], 0);
        assert!(plan.is_empty(), "上限 0 不加格");
    }

    /// 同步是幂等的：拿上一轮结果当 current 再跑一次，不该重复或增删。
    #[test]
    fn overview_plan_is_idempotent() {
        let first = plan_overview_cells(&[], &sessions_fixture(), &[], 12);
        let second = plan_overview_cells(&first, &sessions_fixture(), &[], 12);
        assert_eq!(first, second);
        let third = plan_overview_cells(&second, &serde_json::json!({}), &[], 12);
        assert_eq!(first, third, "快照空了也不删已有格（手机切网期间别把全览清空）");
    }

    /// 分级超时全靠这个判断：内网 800ms、公网 1.5s。判错只是慢一点，不能判反。
    #[test]
    fn lan_base_classification() {
        for lan in [
            "http://192.168.1.5:3081",
            "http://10.0.0.2",
            "http://172.20.0.1:3081/",
            "http://localhost:3081",
            "http://mymac:3081",
            "http://mymac.local:3081",
            "http://[::1]:3081",
            "http://[fe80::1%25en0]:3081",
        ] {
            assert!(is_lan_base(lan), "应判为内网：{lan}");
        }
        for wan in [
            "https://d0438e6bf4e.dsh-pocket.chonghuo.vip:8443",
            "https://example.com",
            "https://8.8.8.8:443",
        ] {
            assert!(!is_lan_base(wan), "应判为公网：{wan}");
        }
    }

    // 内网 streak 只统计真探过的失败：
    // 判定「没 Wi-Fi」时探测被跳过，如果照样累加，streak 会涨到 5，
    // capability_ttl 锁死 300 秒，回到 Wi-Fi 后最长 5 分钟仍显示「内网不通」。
    #[test]
    fn skipped_lan_probe_does_not_count_as_failure() {
        assert_eq!(next_lan_fail_streak(0, false, false), 0);
        assert_eq!(next_lan_fail_streak(2, false, false), 2);
        assert_eq!(next_lan_fail_streak(4, false, false), 4);
    }

    #[test]
    fn probed_lan_failure_increments_streak() {
        assert_eq!(next_lan_fail_streak(0, false, true), 1);
        assert_eq!(next_lan_fail_streak(2, false, true), 3);
        assert_eq!(next_lan_fail_streak(u32::MAX, false, true), u32::MAX);
    }

    #[test]
    fn successful_lan_probe_resets_streak() {
        assert_eq!(next_lan_fail_streak(5, true, true), 0);
        assert_eq!(next_lan_fail_streak(3, true, false), 0);
    }

    /// H6：一轮里多台机器的内网结果聚合成全局 streak，必须与机器遍历顺序无关。
    /// 之前按机器顺序逐条 fold：A 失败(+1)再 B 成功(归零) 得 0，反过来得 1，
    /// 同一批结果因顺序不同结论不同。
    #[test]
    fn fold_lan_fail_streak_is_order_independent() {
        let prev = 2u32;
        // 一台失败、一台成功：任何顺序都归零（有人有 Wi-Fi）。
        let mixed = [(false, true), (true, true)];
        let mut mixed_rev = mixed;
        mixed_rev.reverse();
        assert_eq!(fold_lan_fail_streak(prev, &mixed), 0);
        assert_eq!(fold_lan_fail_streak(prev, &mixed_rev), 0);

        // 两台都真失败：一轮只加一，不能因为两台就 +2。
        let both_fail = [(false, true), (false, true)];
        assert_eq!(fold_lan_fail_streak(prev, &both_fail), 3);

        // 全跳过：信息不足，保持原值。
        let all_skipped = [(false, false), (false, false)];
        assert_eq!(fold_lan_fail_streak(prev, &all_skipped), 2);

        // 失败 + 跳过混合：仍是一轮 +1，与顺序无关。
        let fail_skip = [(false, true), (false, false)];
        let mut fail_skip_rev = fail_skip;
        fail_skip_rev.reverse();
        assert_eq!(fold_lan_fail_streak(prev, &fail_skip), 3);
        assert_eq!(fold_lan_fail_streak(prev, &fail_skip_rev), 3);
    }

    // 断线/重启恢复（issue：关掉或重启 dsh web 后 pocket 静默死亡）：
    // 看门狗探到「active 线路 offline→online」跃变时，用带 PIN 的 entry_url
    // 重新导航一次，就能重新种下登录 cookie、把僵死的页面救回来。
    fn server() -> Server {
        Server {
            id: "s1".into(),
            name: "我的电脑".into(),
            lan_url: "http://192.168.1.5:3081".into(),
            lan_pin: "11112222".into(),
            wan_url: "https://fixed.example.com".into(),
            wan_pin: "33334444".into(),
            ..Default::default()
        }
    }

    fn status(lan_ok: bool, wan_ok: bool) -> LineStatus {
        LineStatus { lan_ok, wan_ok, ..Default::default() }
    }

    // 手机端统一回环口：页面地址永远是 http://127.0.0.1:<中继端口>，
    // 换线只换中继的转发目标。这组用例盯的就是「换线后页面地址必须没变」。
    #[test]
    fn relay_entry_keeps_the_page_on_the_loopback_port() {
        let url = relay_entry(41234, &server(), "lan").expect("内网配了地址就该有回环入口");
        assert!(url.starts_with("http://127.0.0.1:41234/"), "页面必须停在回环口，实际 {url}");
        assert!(url.contains("token=11112222"), "首次导航要带 PIN 种 cookie，实际 {url}");
    }

    #[test]
    fn relay_entry_is_the_same_origin_for_all_three_lines() {
        // 三条线换着走，页面地址的 scheme/host/port 必须一模一样——
        // 只有这样 `same_origin` 才判得相等，页面才不会因为「换了个 source」被重载。
        let mut s = server();
        s.tailcat_url = "tcAAAA".into();
        let mut statuses = HashMap::new();
        statuses.insert(
            "s1".to_string(),
            LineStatus { tailcat_base: "http://127.0.0.1:45000".into(), ..Default::default() },
        );
        let lan = relay_entry(41234, &s, "lan").expect("内网");
        let relay = relay_entry(41234, &s, "relay").expect("中转");
        let tailcat = relay_entry(41234, &s, "tailcat").expect("Tailcat");
        let parse = |u: &str| Url::parse(u).expect("回环地址必须能被解析");
        assert!(same_origin(&parse(&lan), &parse(&relay)), "内网与中转必须同源：{lan} vs {relay}");
        assert!(same_origin(&parse(&relay), &parse(&tailcat)), "中转与 Tailcat 必须同源");
        assert!(relay.contains("token=33334444"), "三条线里只有内网用内网密码：{relay}");
    }

    #[test]
    fn relay_entry_is_absent_without_a_relay_port() {
        // 桌面端、以及安卓上中继起不来时端口是 0：必须退回直连，不能拼出 127.0.0.1:0。
        assert_eq!(relay_entry(0, &server(), "lan"), None);
        let url = view_entry_with(0, &server(), "lan", "");
        assert_eq!(url.as_deref(), Some("http://192.168.1.5:3081/?token=11112222"));
    }

    #[test]
    fn relay_entry_needs_that_line_configured() {
        let mut s = server();
        s.wan_url = String::new();
        assert_eq!(relay_entry(41234, &s, "relay"), None, "没配中转地址就不该给出中转入口");
        // 内网还配着，页面照样能开
        assert!(relay_entry(41234, &s, "lan").is_some());
    }

    #[test]
    fn recovery_target_first_round_never_fires() {
        // 首轮还没有上一轮基线 → 不恢复（避免刚打开就重载）
        let mut cur = HashMap::new();
        cur.insert("s1".to_string(), status(true, false));
        assert_eq!(recovery_target(None, &Some(("s1".into(), "lan".into())), &cur, &[server()]), None);
    }

    #[test]
    fn recovery_target_offline_to_online_fires_with_fresh_url() {
        let mut cur = HashMap::new();
        cur.insert("s1".to_string(), status(true, false));
        let got = recovery_target(Some(false), &Some(("s1".into(), "lan".into())), &cur, &[server()]);
        assert_eq!(got, Some(("s1".to_string(), "http://192.168.1.5:3081/?token=11112222".to_string())));
    }

    #[test]
    fn recovery_target_still_offline_does_not_fire() {
        let mut cur = HashMap::new();
        cur.insert("s1".to_string(), status(false, false));
        assert_eq!(recovery_target(Some(false), &Some(("s1".into(), "lan".into())), &cur, &[server()]), None);
    }

    #[test]
    fn recovery_target_wan_branch() {
        let mut cur = HashMap::new();
        cur.insert("s1".to_string(), status(false, true));
        let got = recovery_target(Some(false), &Some(("s1".into(), "wan".into())), &cur, &[server()]);
        assert_eq!(got, Some(("s1".to_string(), "https://fixed.example.com/?token=33334444".to_string())));
    }

    #[test]
    fn recovery_target_respects_active_channel() {
        // active 记的是 lan，但本轮只有 wan 通 → 不能拿 lan 的地址恢复
        let mut cur = HashMap::new();
        cur.insert("s1".to_string(), status(false, true));
        assert_eq!(recovery_target(Some(false), &Some(("s1".into(), "lan".into())), &cur, &[server()]), None);
    }

    /// 底栏「右侧栏」按钮按 frame 的 `data-rightbar-collapsed` 判开合 —— 在窄屏上
    /// 这是个假信号：右栏此时是官方**浮层**，浮层开着时那条属性仍然是 `true`，
    /// 于是每次都判成「关着」去点「打开」，用户看到的就是按了没反应。
    /// 真信号只有浮层自己的 `data-sidebar-right-open`（外加全屏形态）。
    #[test]
    fn rightbar_toggle_reads_overlay_markers() {
        assert!(
            INJECT_JS.contains("data-sidebar-right-open"),
            "底栏右侧栏按钮必须认浮层标记 data-sidebar-right-open，否则窄屏下永远判成关着"
        );
        assert!(
            INJECT_JS.contains("data-rightbar-fullscreen"),
            "全屏形态（data-rightbar-fullscreen）也要算作已展开"
        );
    }

    /// 手机左上角那颗 DSH 自带侧栏按钮压在状态栏下面（y≈11px）点不到，还会挡标题；
    /// 底栏最左已经有同功能入口，所以只在手机端藏掉 leadingSeat 那一颗。
    /// 桌面窗口还要用它，抽屉里那颗（_sidebarCol 内）是抽屉自己的关闭按钮，都不能动。
    #[test]
    fn leading_seat_toggle_hidden_on_mobile_only() {
        let rule = r#":not([data-pocket-desktop]) [data-mobile-nav="frame"] > [class*="_leadingSeat"]"#;
        assert!(BAR_CSS.contains(rule), "手机端要藏掉 leadingSeat 里的侧栏按钮，且不能连带桌面端一起藏");
        assert!(
            !BAR_CSS.contains(r#"[class*="_sidebarCol"] [class*="_toggle"]"#),
            "抽屉里那颗 sideBar toggle 是抽屉自己的关闭按钮，不能一起藏"
        );
    }

    /// 底栏中间的计数胶囊：DOM 占位 + 样式 + 轮询脚本，三处缺一处就「永远不出现」或「永远停在 0」。
    #[test]
    fn bar_shows_task_and_subagent_counts() {
        assert!(INJECT_JS.contains("__pocket_live_todo"), "任务数要有自己的 span");
        assert!(INJECT_JS.contains("__pocket_live_agent"), "子代理数不能并进任务那句里");
        assert!(INJECT_JS.contains("visibilitychange"), "页面不可见时要停表，否则安卓锁屏后还在每 4s 请求");
        assert!(BAR_CSS.contains("#__pocket_bar .pbc"), "胶囊要绝对居中，否则偏出半个图标宽");
        assert!(
            BAR_CSS.contains(r#"html[data-pocket-land="1"] #__pocket_bar .pbc"#),
            "横屏是左右两条竖栏，中间没有横条，胶囊必须藏掉"
        );
    }

    /// 当前会话 id 只有一个实现，且必须认得出自带刷新也不丢的来源。
    ///
    /// 本版宿主（0.2.2-rc.3）的会话行没有 aria-current / aria-selected / .active，
    /// 壳写进页面的 `__pocketCurrentSession` 在页面刷新后也没了——只靠这两条时，
    /// 远程页刷新一次就认不出自己在看哪条会话，底栏胶囊整颗不出现。
    #[test]
    fn live_capsule_never_hides_silently() {
        // 三次「底栏没数字」都查不出是哪一端断的，因为胶囊把所有失败都藏成了空白。
        // 现在三种失败各有说法：没有会话「—」、请求没成「!状态码/!net」、拿到全 0 带上 id 末六位。
        assert!(
            INJECT_JS.contains("function pocketLiveNote("),
            "取不到数字也要说话，不能把格子留白"
        );
        assert!(
            INJECT_JS.contains("note = '!' + (status || 'net')"),
            "请求失败要把状态码摆出来（401 / 404 / net）"
        );
        assert!(
            INJECT_JS.contains("'任务 0·' + String(data.sessionId || sid || '').slice(-6)"),
            "请求成了但全是 0，要带上认成的那条会话，才看得出是不是认错了会话"
        );
        assert!(
            INJECT_JS.contains("function pocketLiveBoxes()"),
            "每一拍重新抓节点：底栏与脚本谁先落地不该由时序决定"
        );
        assert!(
            INJECT_JS.contains("if (liveBox && !liveSig) pocketLiveNote('…')"),
            "脚本跑到这一步要留个「…」：一片空白时才能分出是没跑到还是请求没成"
        );
        assert!(
            INJECT_JS.contains("setTimeout(function () { if (pocketLiveBoxes()) pocketLiveStart(); }, 500)"),
            "首帧没抓到底栏时要有一次补试，否则一次时序错过就永远没有胶囊"
        );
    }

    #[test]
    fn current_session_survives_a_reload() {
        assert!(
            INJECT_JS.contains("dsh.sessions.current"),
            "要读宿主持久化的「当前会话」（UiWorkspaceService 的 selection 落在 localStorage）"
        );
        assert!(
            INJECT_JS.contains("function pocketCurrentSession()"),
            "取当前会话只能有一处实现，抽屉与胶囊各写一份就会各错各的"
        );
        assert!(
            !INJECT_JS.contains("function pocketSessionId()"),
            "胶囊不该再有第二份取会话逻辑，改成调 pocketCurrentSession()"
        );
        assert!(
            INJECT_JS.contains("'—'"),
            "认不出会话时胶囊要显示一个「—」：和「真没有任务」区分开，否则下一个人还是在盲猜"
        );
    }

    /// 屏幕上看的那条会话优先：宿主把会话 id 挂在对话容器上，
    /// 而 localStorage 的 dsh.sessions.current 只是「上次在侧栏点过谁」，会落后。
    #[test]
    fn current_session_reads_the_visible_conversation() {
        assert!(
            INJECT_JS.contains("[data-conversation-session]"),
            "宿主在对话容器上标了当前会话（data-conversation-session），屏幕上看的是它，要先读它"
        );
        let visible = INJECT_JS
            .find("querySelector('[data-conversation-session]')")
            .unwrap_or(usize::MAX);
        let persisted = INJECT_JS
            .find("getItem('dsh.sessions.current')")
            .unwrap_or(0);
        assert!(
            visible < persisted,
            "可见会话的判断要排在 localStorage 之前：手机上的 dsh.sessions.current 会停在上次侧栏点的那条"
        );
    }

    /// 端点路径跨语言同值：插件里是 lib/live.mjs 的常量，壳里的注入脚本写的字面量。
    #[test]
    fn live_path_matches_plugin_endpoint() {
        let plugin = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../lib/live.mjs"));
        assert!(
            plugin.contains("'/__dsh-pocket/live'"),
            "lib/live.mjs 的端点常量改了，这里要一起改"
        );
        assert!(INJECT_JS.contains("/__dsh-pocket/live"), "注入脚本必须拉插件那条端点");
    }

                #[test]
    fn visible_ms_prefers_pure_link() {
        // 抽屉/顶栏/设置页/面板标题读的都是这个数：纯链路优先。
        // 真机上出现过抽屉写 890ms（完整请求）、面板写 23ms（纯链路），
        // 两个数都对，但用户读不出「现在多快」。
        assert_eq!(visible_ms(890, Some(23)), 23, "有纯链路就用纯链路");
        assert_eq!(visible_ms(890, None), 890, "量不到纯链路才退回完整请求");
        assert_eq!(visible_ms(890, Some(0)), 890, "0 是没量到，不是极快");
    }

        #[test]
    fn recovery_target_unknown_server_does_not_fire() {
        let mut cur = HashMap::new();
        cur.insert("s1".to_string(), status(true, false));
        assert_eq!(recovery_target(Some(false), &Some(("gone".into(), "lan".into())), &cur, &[server()]), None);
    }

    /// active 记的是 `relay` 时，恢复判定必须看中转那条线，不能落到内网。
    ///
    /// 现场症状（2026-11-18）：关掉 Wi-Fi 走中转，页面加载完过一会儿自己重载一次。
    /// 根因就是这里把 `relay` 当成 else 分支读 `lan_ok`：Wi-Fi 一恢复 `lan_ok`
    /// false→true，被判成「线路恢复」并重新导航，而中转那条线从头到尾都是通的。
    #[test]
    fn recovery_target_relay_channel_reads_relay_not_lan() {
        // 中转通、内网不通：active=relay 不该因为内网离线而认为「没恢复」
        let mut relay_up = HashMap::new();
        relay_up.insert("s1".to_string(), status(false, true));
        assert_eq!(
            recovery_target(Some(false), &Some(("s1".into(), "relay".into())), &relay_up, &[server()]),
            Some(("s1".to_string(), "https://fixed.example.com/?token=33334444".to_string())),
            "中转通着就该用中转地址恢复"
        );

        // 中转不通、内网通：active=relay 时不能拿内网的通当作「中转恢复了」。
        // 这正是误重载的成因——内网通了不等于当前这条中转线恢复了。
        let mut lan_up = HashMap::new();
        lan_up.insert("s1".to_string(), status(true, false));
        assert_eq!(
            recovery_target(Some(false), &Some(("s1".into(), "relay".into())), &lan_up, &[server()]),
            None,
            "内网通不等于中转恢复，不能触发重新导航"
        );
    }

    /// `tailcat` 同理：恢复判定要读 tailcat 自己的通断。
    #[test]
    fn recovery_target_tailcat_channel_reads_tailcat() {
        let mut st = status(false, false);
        st.tailcat_ok = true;
        st.tailcat_base = "http://127.0.0.1:49123".into();
        let mut cur = HashMap::new();
        cur.insert("s1".to_string(), st);
        let got = recovery_target(Some(false), &Some(("s1".into(), "tailcat".into())), &cur, &[server()]);
        assert_eq!(
            got.map(|(id, url)| (id, url.contains("49123"))),
            Some(("s1".to_string(), true)),
            "Tailcat 通着就该用回环入口恢复"
        );

        // Tailcat 不通、内网通：同样不能误判成 Tailcat 恢复
        let mut lan_up = HashMap::new();
        lan_up.insert("s1".to_string(), status(true, false));
        assert_eq!(
            recovery_target(Some(false), &Some(("s1".into(), "tailcat".into())), &lan_up, &[server()]),
            None,
            "内网通不等于 Tailcat 恢复"
        );
    }

    /// 线路名判定只能有一个入口：三处消费点都读 `LineId`，不许再写 `channel == "wan"`。
    ///
    /// 这是 SSOT 守卫：`wan` 只是老的线上名，新代码认它必须经 `LineId::parse`。
    #[test]
    fn no_line_branching_on_the_legacy_wan_literal() {
        let src = include_str!("lib.rs");
        // 允许出现在这两处：`LineId::parse` 的兼容映射在 line.rs，不在这里；
        // 本文件只允许测试自身与注释提及 wan 字面量。
        let hits: Vec<&str> = src
            .lines()
            .enumerate()
            .filter(|(_, l)| {
                let t = l.trim_start();
                !t.starts_with("//") && l.contains("== \"wan\"")
            })
            .map(|(_, l)| l)
            .collect();
        assert!(
            hits.is_empty(),
            "线路判定必须走 LineId::parse，不能按 wan 字面量分支；仍有 {} 处：\n{}",
            hits.len(),
            hits.join("\n")
        );
    }

    /// 切网后抽屉要显示「切换中」：状态里得有一个真实信号，不能靠前端猜。
    #[test]
    fn switching_flag_lives_on_line_status() {
        let st = LineStatus::default();
        assert!(!st.switching, "默认不在切换中");
    }

    /// N 格分屏只有 N-1 条边界；边界数对不上时回到等分，别让旧状态把布局带歪。
    #[test]
    fn split_edges_are_normalized() {
        assert_eq!(normalize_edges(0), Vec::<f64>::new());
        assert_eq!(normalize_edges(1), Vec::<f64>::new());
        assert_eq!(normalize_edges(4), vec![0.25, 0.5, 0.75]);
        assert_eq!(effective_split_edges(&[0.2], 3), vec![1.0 / 3.0, 2.0 / 3.0]);
    }

    /// 拖动一条分割线不能把左右任意一格挤到小于最小宽度。
    #[test]
    fn split_edge_clamp_keeps_minimum_cell() {
        let edges = [0.3, 0.6, 0.9];
        assert!((clamp_edge(&edges, 1, 0.88, 0.12) - 0.78).abs() < 1e-9);
        assert!((clamp_edge(&edges, 1, 0.32, 0.12) - 0.42).abs() < 1e-9);
        assert!((clamp_edge(&[0.5], 0, -1.0, 0.12) - 0.12).abs() < 1e-9);
        assert!((clamp_edge(&[0.5], 0, 2.0, 0.12) - 0.88).abs() < 1e-9);
        assert_eq!(clamp_edge(&edges, 9, 0.7, 0.12), 0.7);
        assert_eq!(clamp_edge(&[0.5], 0, f64::NAN, 0.9), 0.5);
    }

    /// 边界处留出的缝只从相邻两格各扣一半，最后一格吃掉右边余数。
    #[test]
    fn split_bounds_leave_gap_at_edges() {
        let cells = split_bounds(1000.0, 800.0, &[0.25, 0.5, 0.75], 10.0);
        assert_eq!(cells.len(), 4);
        assert_eq!(cells[0], (0.0, 0.0, 245.0, 800.0));
        assert_eq!(cells[1], (255.0, 0.0, 240.0, 800.0));
        assert_eq!(cells[2], (505.0, 0.0, 240.0, 800.0));
        assert_eq!(cells[3], (755.0, 0.0, 245.0, 800.0));
    }

    /// 窗口极窄时 GAP 不能把格子压成 0 或负数，也不能把最后一格推出窗外。
    #[test]
    fn split_bounds_never_shrink_below_one_pixel() {
        let cells = split_bounds(20.0, 100.0, &[0.5], 25.0);
        assert!(cells.iter().all(|c| c.2 >= 1.0));
        let last = cells.last().unwrap();
        assert!(last.0 + last.2 <= 20.0 + 1e-9);
    }

    /// 删掉中间一格后，剩下的格按原比例重新铺满，而不是留在旧的绝对位置。
    #[test]
    fn split_drop_cell_keeps_remaining_ratio() {
        let kept = drop_split_cell(&[0.3, 0.7], 1, 3); // 30/40/30 → 50/50
        assert_eq!(kept.len(), 1);
        assert!((kept[0] - 0.5).abs() < 1e-9);
        assert_eq!(drop_split_cell(&[0.5], 0, 2), Vec::<f64>::new());
    }

    #[test]
    fn net_fingerprint_is_throttled() {
        // 每秒采一次指纹在手机上等于持续唤醒射频，间隔必须真的生效。
        assert!(!net_fp_due(Duration::from_millis(0)), "刚采过不能马上再采");
        assert!(!net_fp_due(Duration::from_millis(4_999)), "不到 5 秒不能采");
        assert!(net_fp_due(NET_FP_INTERVAL), "到 5 秒必须采");
        assert!(net_fp_due(Duration::from_secs(30)), "超时很久必须采");
    }

    #[test]
    fn sessions_url_carries_pin_and_path() {
        // 壳没有 sessionKey，只能用 ?token=<PIN> 一次性过鉴权（服务端据此种 cookie）。
        assert_eq!(
            sessions_url("http://192.168.1.5:3081/", "ab 12"),
            "http://192.168.1.5:3081/__dsh-pocket/sessions?token=ab%2012"
        );
        assert_eq!(
            sessions_url("https://fixed.example.com", "p1"),
            "https://fixed.example.com/__dsh-pocket/sessions?token=p1"
        );
    }

    #[test]
    fn sessions_line_prefers_lan_then_wan() {
        let s = server();
        // 内网通 → 走内网（快、不花流量）
        let lan = sessions_line(&s, Some(&status(true, true))).expect("内网在线必须能拉");
        assert_eq!(lan.0, "lan");
        assert_eq!(lan.1, "http://192.168.1.5:3081");
        // 只有中转通 → 走中转
        let relay = sessions_line(&s, Some(&status(false, true))).expect("中转在线必须能拉");
        assert_eq!(relay.0, "relay");
        // 都不通 / 没探测过 → 不拉
        assert!(sessions_line(&s, Some(&status(false, false))).is_none());
        assert!(sessions_line(&s, None).is_none());
    }

    #[test]
    fn sessions_line_needs_pin_and_url() {
        // 没配密码的机器拉不到数据（会 401），不如直接跳过
        let mut no_pin = server();
        no_pin.lan_pin = String::new();
        let line = sessions_line(&no_pin, Some(&status(true, true))).expect("内网没密码就退到中转");
        assert_eq!(line.0, "relay");
        no_pin.wan_pin = String::new();
        assert!(sessions_line(&no_pin, Some(&status(true, true))).is_none(), "两条线都没密码就不拉");
    }

    /// 一台电脑只能用自己那条隧道的回环口，地址不符宁可不通也不能串台。
    #[test]
    fn resolve_tailcat_base_uses_only_matching_address() {
        use line::TailcatState;
        let a = TailcatState {
            connected: true,
            local_port: 41001,
            address: "tc://a".into(),
            ..Default::default()
        };
        let b = TailcatState {
            connected: true,
            local_port: 41002,
            address: "tc://b".into(),
            ..Default::default()
        };
        assert_eq!(resolve_tailcat_base(&a, "tc://a"), Some("http://127.0.0.1:41001".into()));
        assert_eq!(resolve_tailcat_base(&b, "tc://b"), Some("http://127.0.0.1:41002".into()));
        assert_eq!(resolve_tailcat_base(&a, "tc://b"), None, "不能用别的电脑的口");
        assert_eq!(resolve_tailcat_base(&a, ""), None, "没地址不归属");
        let down = TailcatState { address: "tc://a".into(), ..Default::default() };
        assert_eq!(resolve_tailcat_base(&down, "tc://a"), None, "没连上不归属");
    }

    /// 多台隧道上报按 address 合并：同地址替换，不同地址共存，空地址忽略。
    #[test]
    fn merge_tailcat_states_replaces_by_address() {
        use line::TailcatState;
        let mut states = vec![
            TailcatState { address: "tc://a".into(), local_port: 41001, ..Default::default() },
        ];
        merge_tailcat_states(&mut states, vec![
            TailcatState { address: "tc://a".into(), local_port: 41009, ..Default::default() },
            TailcatState { address: "tc://b".into(), local_port: 41002, ..Default::default() },
            TailcatState { address: String::new(), local_port: 41003, ..Default::default() },
        ]);
        assert_eq!(states.len(), 2);
        assert_eq!(states[0].local_port, 41009, "同地址替换");
        assert_eq!(states[1].address, "tc://b");
        assert_eq!(states[1].local_port, 41002);
    }

    #[test]
    fn sessions_candidates_tries_every_configured_line() {
        // 抽屉要一次列出所有能连上的电脑：没探测结论时也要试，内网优先
        let s = server();
        let none = sessions_candidates(&s, None);
        assert_eq!(none.len(), 2, "两条线都配了就该都试");
        assert_eq!(none[0].0, "lan");
        assert_eq!(none[1].0, "relay");
        // 探测说只有中转通 → 中转先试，内网仍然兜底（可能刚回到同一 Wi-Fi）
        let wan_only = sessions_candidates(&s, Some(&status(false, true)));
        assert_eq!(wan_only[0].0, "relay");
        assert_eq!(wan_only.len(), 2);
        // 内网通 → 内网先试
        assert_eq!(sessions_candidates(&s, Some(&status(true, false)))[0].0, "lan");
        // 没密码的线不试（必然 401）
        let mut no_lan = server();
        no_lan.lan_pin = String::new();
        let only_wan = sessions_candidates(&no_lan, None);
        assert_eq!(only_wan.len(), 1);
        assert_eq!(only_wan[0].0, "relay");
        // 两条都没密码 → 一个都不试
        let mut bare = server();
        bare.lan_pin = String::new();
        bare.wan_pin = String::new();
        assert!(sessions_candidates(&bare, None).is_empty());
    }

    /// AG-UI 转发只放行本插件路径，杜绝被当成任意 URL 代理。
    #[test]
    fn agui_path_allowed_only_plugin_prefix() {
        assert!(agui_path_allowed("/__dsh-pocket/agui/run"));
        assert!(agui_path_allowed("/__dsh-pocket/agui/anything"));
        assert!(!agui_path_allowed("/api/health"));
        assert!(!agui_path_allowed("/__dsh-pocket/sessions"));
        assert!(!agui_path_allowed("https://evil.example/__dsh-pocket/agui/run"));
        assert!(!agui_path_allowed(""));
    }

    /// AG-UI 转发地址带PIN且编码，与 sessions_url 同构。
    #[test]
    fn agui_stream_url_carries_encoded_pin_and_path() {
        assert_eq!(
            agui_stream_url("http://192.168.1.5:3081/", "ab 12", AGUI_RUN_PATH),
            "http://192.168.1.5:3081/__dsh-pocket/agui/run?token=ab%2012"
        );
    }

    /// 推流订阅走的端点必须与快照端点同根，带同一个 PIN 过鉴权。
    #[test]
    fn sessions_stream_url_matches_stream_path_and_token() {
        assert_eq!(
            sessions_stream_url("http://192.168.1.5:3081/", "ab 12"),
            "http://192.168.1.5:3081/__dsh-pocket/sessions/stream?token=ab%2012"
        );
        assert!(sessions_stream_url("https://fixed.example.com", "p1").contains(SESSIONS_STREAM_PATH));
    }

    /// 推流帧只唤醒聚合线程：signal 置的 dirty 被一次 wait 消费，不等兜底超时。
    #[test]
    fn sessions_bus_signal_consumes_dirty_once() {
        let bus = SessionsBus::new();
        let started = Instant::now();
        bus.signal();
        bus.signal(); // 一次改名来好几帧，合并成一次
        bus.wait(Duration::from_secs(30));
        assert!(started.elapsed() < Duration::from_secs(1), "有信号必须立刻返回，不能等 30 秒兜底");
        // dirty 已被消费：下一拍没有新信号，gen 不变。
        assert_eq!(bus.gen(), 0, "推流帧不改订阅 gen");
    }

    /// 地址簿/网络/前台变更改 gen 并置 dirty：订阅线程重连，聚合线程也立刻跑一轮。
    #[test]
    fn sessions_bus_bump_gen_wakes_both_sides() {
        let bus = SessionsBus::new();
        let started = Instant::now();
        bus.bump_gen();
        bus.wait(Duration::from_secs(30));
        assert_eq!(bus.gen(), 1, "每次变更 gen 加一");
        assert!(started.elapsed() < Duration::from_secs(1), "变更也要立刻补一轮聚合");
    }

    /// H9：gen 一变就收线，不等 3 次读超时。read 被 timeout_read 阻塞时，
    /// 管理线程已按新 gen 起新订阅，旧线多等一拍就和它双连。
    #[test]
    fn should_drop_stream_on_gen_change_without_waiting_for_quiet() {
        // gen 变了：立刻收线（Stop），不等 quiet 累加。
        assert!(
            matches!(shouldDropStream(false, true, 0), Some(StreamOutcome::Stop)),
            "gen 变更必须即时收线，不给新订阅留双连窗口"
        );
        // 前台挂起也立刻收线。
        assert!(matches!(shouldDropStream(true, false, 0), Some(StreamOutcome::Stop)));
        // 健康连接不收线。
        assert!(shouldDropStream(false, false, 0).is_none());
        // 一次读超时就收线（Broken），不再等 3 次。
        assert!(
            matches!(shouldDropStream(false, false, 1), Some(StreamOutcome::Broken)),
            "一次超时就收线，不能再等 3 次共 90 秒"
        );
    }

    /// 真 diff 必须忽略 at：否则每轮 now_ms() 都变，抽屉会被无变化地反复重画。
    #[test]
    fn sessions_signature_ignores_generated_at_only() {
        let a = serde_json::json!({ "at": 1, "servers": [{ "id": "s1", "workspaces": [] }] });
        let b = serde_json::json!({ "at": 999999, "servers": [{ "id": "s1", "workspaces": [] }] });
        assert_eq!(sessions_signature(&a), sessions_signature(&b));
        let c = serde_json::json!({ "at": 999999, "servers": [{ "id": "s1", "workspaces": [{}] }] });
        assert_ne!(sessions_signature(&a), sessions_signature(&c));
    }

    /// 离线回填的真正来源：在线成功的一轮落进缓存，离线那轮沿用；内容没变不算变更，
    /// 否则每 10 秒白写一次盘。地址簿里删掉的机器要跟着清掉，不能留幽灵。
    #[test]
    fn remember_workspaces_only_records_online_machines_and_reports_changes() {
        let mut cache: HashMap<String, CachedWorkspaces> = HashMap::new();
        let payload = serde_json::json!({ "at": 7, "servers": [
            { "id": "s1", "online": true, "workspaces": [{ "id": "w1" }] },
            { "id": "s2", "online": false, "workspaces": [] },
        ]});
        assert!(remember_workspaces(&mut cache, &payload, 100), "第一次记在线机器要算变更");
        assert_eq!(cache["s1"].at, 100);
        assert_eq!(cache["s1"].workspaces, serde_json::json!([{ "id": "w1" }]));
        assert!(!cache.contains_key("s2"), "离线机器的空列表不能写进缓存");

        // 内容没变：不刷时间戳、不算变更——否则每轮都白写一次文件。
        assert!(!remember_workspaces(&mut cache, &payload, 200), "内容没变不算变更");
        assert_eq!(cache["s1"].at, 100, "内容没变时不要刷新时间戳");

        // 在线却读到空列表：说明用户确实删光了，要覆盖，不能留着旧会话骗人。
        let empty = serde_json::json!({ "at": 8, "servers": [{ "id": "s1", "online": true, "workspaces": [] }] });
        assert!(remember_workspaces(&mut cache, &empty, 300));
        assert_eq!(cache["s1"].workspaces, serde_json::json!([]));

        // 地址簿删掉 s1：缓存跟着走。
        let gone = serde_json::json!({ "at": 9, "servers": [] });
        assert!(remember_workspaces(&mut cache, &gone, 400), "删掉机器要清缓存");
        assert!(cache.is_empty());
    }

    /// 离线那一格要显式说「这是上次的缓存」：渲染端据此灰显，而不是当成当前状态。
    #[test]
    fn session_entry_marks_cached_workspaces_as_stale() {
        let server = Server { id: "s1".into(), name: "S1".into(), ..Default::default() };
        let cached = CachedWorkspaces {
            at: 1730000000000,
            workspaces: serde_json::json!([{ "id": "w1" }]),
        };
        let entry = session_entry_json(&server, None, None, Some(&cached), Some("超时".into()));
        assert_eq!(entry["online"], serde_json::json!(false));
        assert_eq!(entry["stale"], serde_json::json!(true), "离线回填要标 stale");
        assert_eq!(entry["staleAt"], serde_json::json!(1730000000000u64), "要带上是何时读到的");
        assert_eq!(entry["workspaces"], cached.workspaces);

        // 从没成功过的机器：没有缓存，就不能编一个 stale。
        let bare = session_entry_json(&server, None, None, None, Some("超时".into()));
        assert!(bare.get("stale").is_none(), "没有缓存不该标 stale");

        // 在线拿到的新快照不算缓存。
        let snap = serde_json::json!({ "workspaces": [{ "id": "w2" }] });
        let online = session_entry_json(&server, None, Some(snap), Some(&cached), None);
        assert!(online.get("stale").is_none(), "在线快照不是 stale");
    }

    /// 缓存文件坏了（手改、截断）就当作没有缓存，不能让 App 起不来。
    #[test]
    fn parse_sessions_cache_tolerates_broken_file() {
        assert!(parse_sessions_cache("not json").is_empty());
        let ok = parse_sessions_cache(r#"{"s1":{"at":5,"workspaces":[{"id":"w"}]}}"#);
        assert_eq!(ok["s1"].at, 5);
        assert_eq!(ok["s1"].workspaces, serde_json::json!([{ "id": "w" }]));
    }

    /// 产物签名忽略 at 与 generatedAt：否则每帧的 generatedAt 都变，抽屉被无变化重画。
    #[test]
    fn artifacts_signature_ignores_timestamps() {
        let a = serde_json::json!({
            "at": 1,
            "servers": [{ "id": "s1", "generatedAt": 111, "artifacts": [{ "path": "/a.txt", "name": "a.txt" }] }]
        });
        let b = serde_json::json!({
            "at": 999999,
            "servers": [{ "id": "s1", "generatedAt": 999, "artifacts": [{ "path": "/a.txt", "name": "a.txt" }] }]
        });
        assert_eq!(artifacts_signature(&a), artifacts_signature(&b));
        let c = serde_json::json!({
            "at": 999999,
            "servers": [{ "id": "s1", "generatedAt": 999, "artifacts": [{ "path": "/b.txt", "name": "b.txt" }] }]
        });
        assert_ne!(artifacts_signature(&a), artifacts_signature(&c));
    }

    /// SSE 帧解析：从含 retry / ping / 两帧的文本里只取两条 data 载荷。
    #[test]
    fn parse_artifacts_frames_only_takes_snapshot_and_patch() {
        let text = concat!(
            "retry: 3000\n\n",
            "event: snapshot\ndata: {\"generatedAt\":1,\"artifacts\":[{\"name\":\"a.txt\"}]}\n\n",
            ": ping\n\n",
            "event: patch\ndata: {\"generatedAt\":2,\"artifacts\":[{\"name\":\"b.txt\"}]}\n\n",
            "event: heartbeat\ndata: {\"ignored\":true}\n\n",
        );
        let frames = parse_artifacts_frames(text);
        assert_eq!(frames.len(), 2, "只取 snapshot 与 patch 两帧");
        assert_eq!(frames[0]["artifacts"][0]["name"], "a.txt");
        assert_eq!(frames[1]["artifacts"][0]["name"], "b.txt");
    }

    /// 一条 404、一条有数据：产物行只对有数据那条带 artifacts，404 那条带 error。
    #[test]
    fn artifact_entry_keeps_error_and_artifacts_separate() {
        let s1 = Server { id: "s1".into(), name: "电脑一".into(), ..server() };
        let s2 = Server { id: "s2".into(), name: "电脑二".into(), ..server() };
        let snap = serde_json::json!({ "generatedAt": 1, "artifacts": [{ "name": "a.txt" }] });
        let ok = artifact_entry_json(&s1, None, Some(&snap));
        let err = artifact_entry_json(&s2, Some("旧插件".into()), None);
        assert_eq!(ok["artifacts"][0]["name"], "a.txt");
        assert_eq!(ok.get("error"), None);
        assert_eq!(err["artifacts"].as_array().unwrap().len(), 0);
        assert_eq!(err["error"], "旧插件");
    }

    /// 连接池每台机器只订一条线：内网优先、尊重 lan_capable、密码冷却期不建连。
    #[test]
    fn sessions_targets_picks_one_line_per_machine() {
        let shared = Shared::default();
        {
            let mut st = shared.lock().unwrap();
            st.lan_capable = true;
            st.servers.push(server());
            st.status.insert("s1".into(), status(true, true));
        }
        let one = sessions_targets(&shared);
        assert_eq!(one.len(), 1, "一台机器只开一条长连接");
        assert_eq!(one[0].0, "s1");
        assert_eq!(one[0].1, "http://192.168.1.5:3081", "内网通就订内网");

        // 内网不可达：跳过 lan 线，改订公网。
        shared.lock().unwrap().lan_capable = false;
        let wan = sessions_targets(&shared);
        assert_eq!(wan[0].1, "https://fixed.example.com");

        // 密码冷却期内的机器先不建连，免得把代理限速锁续期。
        shared.lock().unwrap().session_auth_hold
            .insert("s1".into(), Instant::now() + Duration::from_secs(120));
        assert!(sessions_targets(&shared).is_empty());
    }

    #[test]
    fn session_entry_offline_keeps_cached_workspaces_and_reason() {
        let s = server();
        let cached = CachedWorkspaces {
            at: 1,
            workspaces: serde_json::json!([{ "id": "w", "sessions": [{ "id": "a" }] }]),
        };
        let entry = session_entry_json(
            &s,
            Some(("lan", "http://x".into(), "p".into())),
            None,
            Some(&cached),
            Some("超时（2500ms 没响应）".into()),
        );
        assert_eq!(entry["online"], serde_json::json!(false), "没拿到快照就是离线，抽屉要据此画横幅");
        assert_eq!(entry["workspaces"][0]["id"], serde_json::json!("w"), "离线要保留上次读到的项目");
        assert_eq!(entry["error"], serde_json::json!("超时（2500ms 没响应）"));
        assert_eq!(entry["name"], serde_json::json!("我的电脑"));
        assert_eq!(entry["channel"], serde_json::json!("lan"));
    }

    #[test]
    fn session_entry_offline_without_cache_stays_empty() {
        let s = server();
        let entry = session_entry_json(&s, None, None, None, Some("连不上".into()));
        assert_eq!(entry["online"], serde_json::json!(false));
        assert_eq!(entry["workspaces"], serde_json::json!([]), "没有缓存时不能编造项目");
        assert!(entry.get("stale").is_none(), "没有缓存就不是「上次读到的」，不能标 stale");
        assert_eq!(entry["error"], serde_json::json!("连不上"));
    }

    #[test]
    fn remember_workspaces_indexes_online_servers_and_defaults_missing_list() {
        let payload = serde_json::json!({ "servers": [
            { "id": "s1", "online": true, "workspaces": [{ "id": "w1" }] },
            { "id": "s2", "online": true }
        ]});
        let mut cache: HashMap<String, CachedWorkspaces> = HashMap::new();
        assert!(remember_workspaces(&mut cache, &payload, 5));
        assert_eq!(cache["s1"].workspaces[0]["id"], serde_json::json!("w1"));
        assert_eq!(cache["s2"].workspaces, serde_json::json!([]), "缺 workspaces 的机器按空数组兜底");
    }

    #[test]
    fn open_session_js_escapes_the_id() {
        // 会话 id 来自远端 JSON，直接拼进 JS 字符串会被引号截断。
        let js = open_session_js("session-\"x\"", "ws-1");
        assert!(js.contains(r#"session-\"x\""#), "id 必须按 JSON 字符串转义后注入：{js}");
        assert!(js.contains("left = 200"), "冷启动时钩子可能还没挂，必须带重试（窗口盖住中继上的十几秒 boot）");
        assert!(js.contains("data-session-id"), "钩子缺失时要能退化成点列表项");
        assert!(
            js.contains("__dshPocketOpenInWorkspace") && js.contains(r#""ws-1""#),
            "有工作区时要先连工作区再开会话：换电脑后工作区没接上，直接开会话是空会话"
        );
    }

    #[test]
    fn session_entry_online_passes_workspaces_through() {
        let s = server();
        let snapshot = serde_json::json!({ "workspaces": [{ "id": "w", "sessions": [] }] });
        let entry = session_entry_json(&s, None, Some(snapshot), None, None);
        assert_eq!(entry["online"], serde_json::json!(true));
        assert_eq!(entry["workspaces"][0]["id"], serde_json::json!("w"));
        assert!(entry.get("error").is_none(), "成功时不该有 error 字段");
    }

    fn taken_ports(ports: &[u16]) -> std::collections::BTreeSet<u16> {
        ports.iter().copied().collect()
    }

    /// 端口必须对同一个 id 稳定：App 重启后 iframe 地址不变，前端缓存才有意义。
    #[test]
    fn embed_port_is_stable_per_id_and_in_range() {
        let a = embed_proxy::embed_port_for("s1", &taken_ports(&[])).unwrap();
        let b = embed_proxy::embed_port_for("s1", &taken_ports(&[])).unwrap();
        let c = embed_proxy::embed_port_for("s2", &taken_ports(&[])).unwrap();
        assert_eq!(a, b, "同一个 id 每次必须落在同一个端口");
        assert!((39000..=39999).contains(&a), "端口必须落在反代区间：{a}");
        assert!((39000..=39999).contains(&c));
        assert_ne!(a, c, "不同 id 不应挤在同一个端口（哈希碰撞才顺延）");
    }

    /// 端口被占时顺延，且不会越出区间；整段占满时明确返回 None。
    #[test]
    fn embed_port_skips_taken_and_reports_exhaustion() {
        let first = embed_proxy::embed_port_for("s1", &taken_ports(&[])).unwrap();
        let second = embed_proxy::embed_port_for("s1", &taken_ports(&[first])).unwrap();
        assert_ne!(first, second);
        assert!((39000..=39999).contains(&second));
        let all: std::collections::BTreeSet<u16> = (39000..=39999).collect();
        assert_eq!(embed_proxy::embed_port_for("s1", &all), None, "端口用尽要如实返回");
    }

    /// 只有内网 http 线路能走字节级转发；公网 https 不能在这里终结 TLS。
    #[test]
    fn embed_upstream_only_accepts_intranet_http() {
        assert_eq!(
            embed_proxy::parse_http_upstream("http://192.168.1.5:3081/path"),
            Some(("192.168.1.5".to_string(), 3081))
        );
        assert_eq!(
            embed_proxy::parse_http_upstream("http://mymac:3081"),
            Some(("mymac".to_string(), 3081))
        );
        assert_eq!(
            embed_proxy::parse_http_upstream("http://mymac"),
            Some(("mymac".to_string(), 80))
        );
        assert_eq!(embed_proxy::parse_http_upstream("https://x.example.com"), None);
        assert_eq!(embed_proxy::parse_http_upstream("不是地址"), None);
        assert_eq!(embed_proxy::parse_http_upstream(""), None);
        assert!(embed_proxy::upstream_for("http://192.168.1.5:3081", "  ").is_none(), "没 PIN 没法替用户登录");
        let up = embed_proxy::upstream_for("http://192.168.1.5:3081", " pin-1 ").unwrap();
        assert_eq!(up.host, "192.168.1.5");
        assert_eq!(up.port, 3081);
        assert_eq!(up.token, "pin-1");
    }

    /// 首次请求补 `?token=`；Host 改上游；Origin/Referer 原样——改了可能触发上游校验。
    #[test]
    fn embed_rewrite_injects_token_and_host_but_keeps_origin() {
        let up = embed_proxy::upstream_for("http://192.168.1.5:3081", "pin 1&2").unwrap();
        let head = "GET /?x=1 HTTP/1.1\r\nHost: 127.0.0.1:39000\r\nCookie: a=1\r\nOrigin: http://127.0.0.1:39000\r\nReferer: http://127.0.0.1:39000/\r\n\r\n";
        let out = embed_proxy::rewrite_request_head(head, &up);
        assert!(
            out.starts_with("GET /?x=1&token=pin%201%262 HTTP/1.1\r\n"),
            "首次请求要带上编码后的 PIN：{out}"
        );
        assert!(out.contains("Host: 192.168.1.5:3081\r\n"), "Host 必须指向上游：{out}");
        assert!(out.contains("Cookie: a=1; dsh_pocket_token=pin 1&2"), "cookie 要归一化到本机 PIN：{out}");
        assert!(out.contains("Origin: http://127.0.0.1:39000\r\n"), "Origin 不能改：{out}");
        assert!(out.contains("Referer: http://127.0.0.1:39000/\r\n"), "Referer 不能改：{out}");
        assert!(out.ends_with("\r\n\r\n"), "头部终止符必须保留：{out}");
    }

    /// 已经有 token 查询串 / 已经带了 cookie 时不再往地址栏塞 token。
    #[test]
    fn embed_rewrite_does_not_duplicate_token() {
        let up = embed_proxy::upstream_for("http://192.168.1.5:3081", "pin-1").unwrap();
        let by_query = embed_proxy::rewrite_request_head(
            "GET /p?token=other HTTP/1.1\r\nHost: h\r\n\r\n",
            &up,
        );
        assert!(by_query.starts_with("GET /p?token=other HTTP/1.1\r\n"), "已有 token 查询串不改写：{by_query}");

        let by_cookie = embed_proxy::rewrite_request_head(
            "GET /p HTTP/1.1\r\nHost: h\r\nCookie: dsh_pocket_token=old; b=2\r\n\r\n",
            &up,
        );
        assert!(by_cookie.starts_with("GET /p HTTP/1.1\r\n"), "已带 cookie 时不加查询串：{by_cookie}");
        assert!(by_cookie.contains("Cookie: b=2; dsh_pocket_token=pin-1"), "旧值必须换成本机 PIN：{by_cookie}");
    }

    /// 没有 Cookie 头时补一条；响应/请求里的其它头按原顺序保留。
    #[test]
    fn embed_rewrite_adds_cookie_when_missing() {
        let up = embed_proxy::upstream_for("http://192.168.1.5:3081", "pin-1").unwrap();
        let out = embed_proxy::rewrite_request_head(
            "POST /api HTTP/1.1\r\nHost: h\r\nContent-Length: 0\r\n\r\n",
            &up,
        );
        assert!(out.contains("\r\nCookie: dsh_pocket_token=pin-1\r\n"), "缺 Cookie 头要补：{out}");
        assert!(out.contains("\r\nContent-Length: 0\r\n"), "其它头不能被吞：{out}");
        assert!(out.starts_with("POST /api?token=pin-1 HTTP/1.1\r\n"), "首次请求补 token：{out}");
    }

    /// 顶栏首字母块：取名称第一个字符；中文原名、英文大写、空名称给问号。
    #[test]
    fn facade_initial_uses_first_char() {
        assert_eq!(initial_of("我的电脑"), "我");
        assert_eq!(initial_of("  mac"), "M", "首字母要大写，前后空格不算");
        assert_eq!(initial_of(""), "?", "空名称也要有个占位，不能渲染成空白方块");
    }

    /// 源码文本：注入脚本是字符串常量，结构断言只能对着源码读（与 JS 侧的守卫同思路）。
    fn source() -> String {
        std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/lib.rs")).expect("读 lib.rs")
    }

    /// 整页是一张画布：左右两块面板共用一套手势状态机。手指落在屏幕哪一侧都算起手，
    /// 由位移方向决定露出哪块板；松手阈值按面板宽度的 1/3 算，不看视口宽度。
    /// 两侧各写一套时互斥只能靠人写 if，漏一条就是两块板一起动——所以这里钉「只有一个入口」。
    #[test]
    fn facade_gesture_is_one_shared_controller() {
        assert!(
            !REMOTE_FACADE_JS.contains("START_RATIO"),
            "起手区是整屏：不能再留按 clientX 判半屏的门槛"
        );
        assert!(
            REMOTE_FACADE_JS.contains("var PANEL_SETTLE_RATIO = 1 / 3;"),
            "松手阈值只有一份，且按面板宽度而非视口宽度算"
        );
        // 两条 touchstart：一条是网页版/桌面端的跟手（手机上有原生接管时整体不装，
        // 见 NATIVE_PANELS），另一条只把「这一指落在横向可滚元素里」报给原生壳。
        // 真正算位移的只有前者，所以仍是一套。
        assert_eq!(
            REMOTE_FACADE_JS.matches("addEventListener('touchstart'").count(),
            2,
            "跟手只有一套 touchstart，外加一条锁横滑上报"
        );
        assert!(
            REMOTE_FACADE_JS.contains("if (!NATIVE_PANELS) {"),
            "手机上有原生接管时页面这套不装：两套同时活着就是打架的来源"
        );
        assert_eq!(
            REMOTE_FACADE_JS.matches("addEventListener('touchmove'").count(),
            1,
            "整页只能有一套 touchmove"
        );
        assert_eq!(
            REMOTE_FACADE_JS.matches("addEventListener('touchend'").count(),
            1,
            "整页只能有一套 touchend"
        );
        assert!(
            REMOTE_FACADE_JS.contains("function pickPanel(dx)"),
            "出哪块板只能有一个判断入口"
        );
        assert!(
            REMOTE_FACADE_JS.contains("function panelSettle(side, dx)"),
            "松手开不开，左右共用同一个函数"
        );
        assert!(
            REMOTE_FACADE_JS.contains("inHorizontalScroller(ev.target)"),
            "落在可横滚元素（代码块、表格）里不能起手，那是页面自己的手势"
        );
        assert!(
            REMOTE_FACADE_JS.contains("var EDGE_PX = 32;"),
            "最边缘那条仍按 EDGE_PX = 32 记录，供真机排查与原生豁免对齐"
        );
    }

    /// 手势监听要挂在捕获阶段：页面自己的 touch 处理（DSH 的手机布局有横滑）一旦
    /// stopPropagation，冒泡到 document 的监听就再也收不到，表现为「完全不触发」。
    #[test]
    fn facade_gesture_listens_in_capture_phase() {
        assert!(
            REMOTE_FACADE_JS.contains("capture: true"),
            "touchstart/touchmove 必须在捕获阶段监听，避免被页面自己的手势拦掉"
        );
        assert!(
            REMOTE_FACADE_JS.contains("passive: false"),
            "不声明 passive:false 就 preventDefault 不了，横向手势会被当成页面滚动"
        );
    }

    /// 抽屉底部只有一颗齿轮图标：设置是导航链接；添加电脑归设置页，抽屉里不再重复。
    #[test]
    fn facade_drawer_has_one_settings_icon() {
        assert!(
            REMOTE_FACADE_JS.contains("data-pd=\"settings\""),
            "抽屉底部要有「设置」入口"
        );
        assert!(
            !REMOTE_FACADE_JS.contains("data-pd=\"add\""),
            "添加电脑不该再出现在抽屉里（它在设置页）"
        );
        assert!(
            REMOTE_FACADE_JS.contains("__APP_SETTINGS__"),
            "设置的地址由壳填（远程页不知道 App 页在哪）"
        );
        assert!(
            REMOTE_FACADE_JS.contains("<svg viewBox=\"0 0 24 24\""),
            "设置按钮画成图标，不写文字"
        );
    }

    /// 两个入口走自定义协议/App 页查询串：桌面端由 on_navigation 拦下切视图，
    /// 手机端导航回本地页再补一次点击。
    #[test]
    fn app_links_and_navigation_intercept_exist() {
        let src = source();
        assert!(src.contains("dshpocket://{view}"), "桌面端要发自定义协议");
        assert!(
            src.contains("?pocket_view={view}"),
            "手机端要带 pocket_view 查询串（跨文档导航才会触发 page load）"
        );
        assert!(
            src.contains("\"settings\" | \"add\" =>"),
            "on_navigation 必须有 settings/add 拦截分支"
        );
        assert!(
            src.contains("open_app_view_in_app"),
            "本地页要替用户点那颗按钮（设置/添加电脑的完整逻辑都在页面里）"
        );
    }

    #[test]
    fn app_link_points_at_the_app_page() {
        let link = app_link("http://192.168.1.46:3081", "settings");
        if cfg!(desktop) {
            assert_eq!(link, "dshpocket://settings");
        } else {
            // 关键：不能用远程 origin（那只会刷新远程页），必须回本地页
            assert_eq!(link, "http://tauri.localhost/?pocket_view=settings");
        }
    }

    #[test]
    fn app_view_from_url_only_accepts_known_views() {
        let hit = Url::parse("http://tauri.localhost/?pocket_view=settings").unwrap();
        assert_eq!(app_view_from_url(&hit), Some("settings"));
        let add = Url::parse("http://tauri.localhost/?pocket_view=add").unwrap();
        assert_eq!(app_view_from_url(&add), Some("add"));
        let plain = Url::parse("http://tauri.localhost/").unwrap();
        assert_eq!(app_view_from_url(&plain), None, "普通打开不要抢用户的会话");
        let junk = Url::parse("http://tauri.localhost/?pocket_view=nope").unwrap();
        assert_eq!(app_view_from_url(&junk), None, "未知视图一律不理");
    }

    /// 抽屉是推送式：打开时正文整体右移，不盖一层灰。遮罩只保留「点一下就关」，
    /// 不能再有暗色 background —— 那会把用户刚看的位置盖掉。
    #[test]
    fn facade_drawer_pushes_body_without_dim_mask() {
        assert!(
            REMOTE_FACADE_CSS.contains("html.pd-open"),
            "推送位移要有专门的打开态类（html.pd-open）"
        );
        assert!(
            REMOTE_FACADE_CSS.contains("html.pd-open body > *"),
            "正文的顶层子节点要整体右移，而不是只挪抽屉"
        );
        assert!(
            REMOTE_FACADE_JS.contains("classList.add('pd-open')"),
            "打开抽屉时要把打开态类加到根元素上"
        );
        assert!(
            !REMOTE_FACADE_CSS.contains("rgba(20,20,19,.34)"),
            "遮罩不能再有暗色背景"
        );
        assert!(
            REMOTE_FACADE_CSS.contains("--pd-w:min(80vw,320px)"),
            "抽屉宽 min(80vw, 320px)，正文位移量与它同一个变量"
        );
        assert!(
            REMOTE_FACADE_CSS.contains("html.pd-open #__pocket_bar,html.pd-open #__pocket_top"),
            "fixed 的顶栏/底栏要跟着一起平移，否则抽屉打开时它们还停在原位"
        );
    }

    /// 横屏是「电脑版」布局：抽屉直接停在左边，页面收窄到它右边，不做推送位移。
    /// 推送位移在横屏会把右侧视窗顶出屏幕 —— 用户原话「不要把右侧视窗挤开」。
    #[test]
    fn facade_landscape_docks_drawer_without_pushing_page() {
        assert!(
            REMOTE_FACADE_CSS.contains("html.pd-dock #__pocket_drawer{transform:none}"),
            "横屏抽屉直接停在原位（pd-dock），不是靠滑动临时拉开"
        );
        assert!(
            REMOTE_FACADE_CSS.contains("html.pd-dock body > *{transform:none"),
            "停靠态绝不能平移正文：横屏下平移就把右侧视窗顶出屏幕了"
        );
        assert!(
            REMOTE_FACADE_CSS.contains(r#"html.pd-dock [data-mobile-nav="frame"]"#),
            "页面要给抽屉让出那一条宽度，否则内容被压在抽屉底下"
        );
        assert!(
            REMOTE_FACADE_CSS.contains("*:has(> [data-shell-overlay])"),
            "横屏走的是桌面布局，`data-mobile-nav` 那时没挂；页面骨架要靠宿主钩子认"
        );
        assert!(
            REMOTE_FACADE_CSS.contains("padding-left:var(--pd-w)"),
            "让位靠内边距：页面框不动，内容整体移到抽屉右边"
        );
        assert!(
            REMOTE_FACADE_CSS.contains("box-sizing:border-box"),
            "加了内边距必须配 border-box，否则页面比视口宽一截又溢出"
        );
    }

    /// 横屏进去就展开抽屉，不用再点一次 ☰；转回竖屏或用户手动收起时回到推送式。
    #[test]
    fn facade_landscape_auto_opens_drawer() {
        assert!(
            REMOTE_FACADE_JS.contains("data-pocket-land"),
            "方向只认壳打好的横屏标记，不在抽屉脚本里重算一遍"
        );
        assert!(
            REMOTE_FACADE_JS.contains("classList.add('pd-dock')"),
            "进入横屏要把抽屉切成停靠态"
        );
        assert!(
            REMOTE_FACADE_JS.contains("function syncLandDock"),
            "横屏切换要有一个能被进页面/转屏/resize 复用的同步函数"
        );
        assert!(
            REMOTE_FACADE_JS.contains("new MutationObserver(syncLandDock)"),
            "转屏由壳的 syncLand 打标记，晚 150ms 才跑；只认标记变化才不会被时序坑"
        );
    }

    /// 桌面窗口里点 DSH 视窗不该把抽屉收起：那层「点外面关」的透明遮罩
    /// 在桌面端必须整个摘掉，否则选文字/点输入框都先命中遮罩。
    #[test]
    fn facade_desktop_drawer_has_no_click_to_close_mask() {
        assert!(
            REMOTE_FACADE_CSS.contains(r#"html[data-pocket-desktop="1"] #__pocket_mask{display:none!important}"#),
            "桌面端要按 data-pocket-desktop 把遮罩强制藏起来"
        );
        assert!(
            REMOTE_FACADE_JS.contains("getAttribute('data-pocket-desktop')"),
            "抽屉脚本要认桌面标记，决定遮罩参不参与"
        );
        assert!(
            REMOTE_FACADE_JS.contains("if (!DESKTOP_NO_MASK) mask.classList.add('open')"),
            "桌面端开抽屉不给遮罩挂 open 类"
        );
        assert!(
            REMOTE_FACADE_JS.contains("if (!DESKTOP_NO_MASK) mask.addEventListener('click', closeDrawer)"),
            "遮罩的点击关闭只在非桌面端绑定"
        );
    }

    /// Android 的返回手势由原生 Activity 接管，注入侧只负责上报抽屉开合与暴露关闭钩子。
    #[test]
    fn facade_reports_drawer_state_to_native_back_handler() {
        assert!(
            REMOTE_FACADE_JS.contains("window.PocketUI.setDrawerOpen(open)"),
            "开合抽屉要告诉原生，否则返回手势不知道抽屉是否盖在上面"
        );
        assert!(
            REMOTE_FACADE_JS.contains("catch (e) {}"),
            "桥只在 Android 存在，其它平台必须被 try/catch 兜住"
        );
        assert!(
            REMOTE_FACADE_JS.contains("window.__pocketCloseDrawer = closeDrawer;"),
            "原生返回手势调的是 window.__pocketCloseDrawer"
        );
        let open_at = REMOTE_FACADE_JS.find("function openDrawer()").expect("要有 openDrawer");
        let tell_open = REMOTE_FACADE_JS.find("tellNative(true)").expect("open 要上报");
        assert!(open_at < tell_open, "上报要发生在抽屉状态改成打开之后");
    }

    /// 底栏不再有机器胶囊与设置齿轮：换机器走抽屉，设置走抽屉底部。
    #[test]
    fn bottom_bar_keeps_only_tool_keys() {
        // Rust 内联 HTML 是转义过的字符串，先还原引号再找标签（与 JS 侧守卫同做法）。
        let src = source().replace("\\\"", "\"");
        assert!(!BAR_CSS.contains(".pp"), "机器胶囊的样式要删干净，不能留死代码");
        assert!(
            !src.contains(concat!("class=", "\"pp\"")),
            "底栏模板里不能再输出胶囊容器"
        );
        // 断言串用 concat! 拼，避免把断言自己的字面量也算进源码里（否则永远为真）。
        assert!(
            !src.contains(concat!("closest('a", ".pill')")),
            "胶囊的点击逻辑要跟着删（底栏不再有机器切换）"
        );
        let drawer = src.find("id=\"__pocket_drawer_btn\"").expect("抽屉键必须在底栏");
        let menu = src.find("id=\"__pocket_menu\"").expect("侧栏键必须在底栏");
        assert!(drawer < menu, "抽屉键要排在最左边，侧栏键在它之后");
        assert!(
            src.contains("M4 6h16M4 12h16M4 18h16"),
            "抽屉图标是三条等长横线，与侧栏键（矩形+左竖线）区分开"
        );
        assert!(
            !src.contains(concat!("M4 6h16M4 12h9", "M4 18h16")),
            "抽屉图标不能再用「中间短」的三条线"
        );
    }

    /// 嵌入模式的面板页由前端自己画 UI（on_page_load 对它直接 return）：
    /// 注入只作用于顶层远程页，跨源 iframe 里的内容收不到。这条钉住边界，
    /// 免得以后有人以为「iframe 里也会被注入」而删掉面板页的兜底。
    #[test]
    fn panel_page_is_not_facade_injected() {
        assert!(
            source().contains("embed_proxy::is_panel_url(&url)"),
            "on_page_load 必须显式跳过面板页"
        );
    }

    /// 切机器时主 webview 复用同一个文档，注入是幂等的：`#__pocket_bar` 已存在就
    /// 直接 return。顶栏标题有 MutationObserver 兜着会跟着刷新，平台图标没有——
    /// 于是「切过去了，图标还是上一台」。这条钉住对齐图标必须发生在幂等 return 之前。
    #[test]
    fn reinject_refreshes_top_icon_before_early_return() {
        let src = source();
        let icon_update = src
            .find("priorAv.className")
            .expect("注入脚本要有重入时对齐平台图标的分支");
        let early_return = src
            .find("if (document.getElementById('__pocket_bar')) return;")
            .expect("注入脚本要保留幂等 return");
        assert!(
            icon_update < early_return,
            "对齐图标必须写在幂等 return 之前，否则切机器后图标停在上一台"
        );
        assert!(
            src.contains("__PLATFORM_LIT__") && src.contains("__NAME_LIT__"),
            "control_bar 要把这次的平台与机器名当字面量交给注入脚本"
        );
    }

    /// 顶栏两条线路各写各的：通的那条给延迟，不通的写「—」，不许把没探测到的编成 0 ms。
    #[test]
    fn meta_line_writes_the_current_line_only() {
        // 当前走内网：写「内网」+ 自己的延迟，配色 lan。
        let mut lan = status(true, false);
        lan.lan_ms = 16;
        let got = meta_line("lan", Some(&lan));
        assert!(got.contains(">内网</span>") && got.contains(">16ms</span>"), "通的内网写延迟：{got}");
        assert!(got.contains("line lan"), "内网用 lan 配色：{got}");

        // 当前走中转：写「中转」，读的是中转自己的延迟，不是内网的。
        let mut relay = status(false, true);
        relay.wan_ms = 33;
        let got = meta_line("relay", Some(&relay));
        assert!(got.contains(">中转</span>") && got.contains(">33ms</span>"), "中转读自己的延迟：{got}");
        assert!(got.contains("line relay"), "中转用 relay 配色：{got}");

        // 当前走 Tailcat：写「Tailcat」。
        let mut tc = status(false, false);
        tc.tailcat_ok = true;
        tc.tailcat_ms = 21;
        let got = meta_line("tailcat", Some(&tc));
        assert!(got.contains(">Tailcat</span>") && got.contains(">21ms</span>"), "Tailcat 读自己的延迟：{got}");

        // 切网中：写「切换中」，不写上一张网的旧数字。
        let mut switching = status(true, false);
        switching.lan_ms = 16;
        switching.switching = true;
        let got = meta_line("lan", Some(&switching));
        assert!(got.contains(">切换中</span>"), "切网中要写切换中：{got}");
        assert!(!got.contains("16ms"), "切网中不能继续显示旧延迟：{got}");

        // 说通但没测到延迟：不要编数字。
        let mut unknown = status(true, false);
        unknown.lan_ms = 0;
        let got = meta_line("lan", Some(&unknown));
        assert!(got.contains(">内网</span>") && got.contains(">—</span>"), "没测到延迟时不要编数字：{got}");
    }

    /// 会话接口回了「要密码」时进入冷却：后台轮询不能一直拿同一个错密码去试，
    /// 那会把代理的限速锁一直续期，用户手动输对密码也进不来。
    #[test]
    fn auth_hold_stops_retrying_a_locked_machine() {
        let shared = Shared::default();
        {
            let mut st = shared.lock().unwrap();
            st.servers.push(Server {
                id: "x".into(),
                name: "X".into(),
                lan_url: "http://192.0.2.9:3081".into(),
                lan_pin: "11112222".into(),
                ..Default::default()
            });
            st.session_auth_hold
                .insert("x".into(), Instant::now() + Duration::from_secs(120));
        }
        let payload = collect_sessions(&shared);
        let entry = &payload["servers"][0];
        let error = entry["error"].as_str().unwrap_or_default();
        assert!(error.contains("秒后自动重试"), "冷却期内直接说明还要等多久：{error}");
        assert!(
            error.contains("设置里改掉密码"),
            "要给用户一条能自己解决的出路：{error}"
        );
    }

    /// 远程页抽屉按「电脑 → 工作区 → 会话」分组：分组数据必须由壳注入（LINKS + SNAPSHOT）。
    #[test]
    fn facade_drawer_groups_sessions_under_each_machine() {
        assert!(
            REMOTE_FACADE_JS.contains("var LINKS = __LINKS__") && REMOTE_FACADE_JS.contains("var SNAPSHOT = __SESSIONS__"),
            "抽屉需要壳注入的机器表与会话快照，否则只能显示当前这台"
        );
        assert!(
            REMOTE_FACADE_JS.contains("byId[snaps[i].id] = snaps[i]"),
            "会话要按机器 id 归到各自那一组"
        );
        assert!(
            REMOTE_FACADE_JS.contains("text('div', 'pd-g'"),
            "每台电脑是一个 .pd-g 分组"
        );
    }

    /// 空白会话（还没发过一句）只在它就是当前打开那条时出现——和宿主 sessionVisible 一致。
    /// 否则同一个工作区下会同时挂出好几条「新会话」，用户看到的是一模一样的行。
    #[test]
    fn facade_drawer_hides_blank_sessions_except_the_current_one() {
        assert!(
            REMOTE_FACADE_JS.contains("one.blank && one.id !== curSession"),
            "空白会话要按「是不是当前这条」过滤，不能全放出来"
        );
        assert!(
            REMOTE_FACADE_JS.contains("var curSession = currentSessionId();"),
            "过滤要用当前会话 id，且只在重画时取一次"
        );
    }

    /// 会话行下面显示它用的模型：品牌图标取自随包的 brand-marks.json。
    #[test]
    fn facade_drawer_shows_the_model_each_session_uses() {
        assert!(
            REMOTE_FACADE_JS.contains("var BRANDS = __BRANDS__"),
            "品牌图标表要由壳注入，远程页自己拉不到插件的资源"
        );
        assert!(
            REMOTE_FACADE_JS.contains("function modelLine(model)"),
            "抽屉要能把 model 画成一行（图标 + 模型名）"
        );
        assert!(
            REMOTE_FACADE_JS.contains("modelLine(s.model)"),
            "会话行要真的用上 model 字段"
        );
        let marks: serde_json::Value = serde_json::from_str(BRAND_MARKS).expect("品牌图标表必须是合法 JSON");
        assert!(
            marks["deepseek"]["svg"].as_str().map_or(false, |s| s.contains("<path")),
            "deepseek 的 mark 要真的是一段 svg"
        );
    }

    /// 抽屉里的工作区（项目）行可以收起/展开：一台电脑下十几个项目摊开一屏装不下，
    /// 折叠只切会话容器的 class、不整表重建，状态记在 sessionStorage 里且延迟落盘。
    #[test]
    fn facade_drawer_workspaces_collapse() {
        assert!(
            REMOTE_FACADE_JS.contains("var FOLD = (function ()"),
            "折叠状态要有处存（sessionStorage 的 pd-ws-fold）"
        );
        assert!(
            REMOTE_FACADE_JS.contains("sessionStorage.getItem('pd-ws-fold')")
                && REMOTE_FACADE_JS.contains("sessionStorage.setItem('pd-ws-fold'"),
            "折叠状态要读也要写，否则关掉抽屉再开就复位"
        );
        assert!(
            REMOTE_FACADE_JS.contains("function toggleFold(key, row, box)")
                && REMOTE_FACADE_JS.contains("toggleFold(key, row, box);"),
            "工作区行点了要真的切换折叠态，并把行与容器一起交给局部切换"
        );
        assert!(
            REMOTE_FACADE_JS.contains("function scheduleSaveFold()"),
            "折叠持久化要挪出点击路径（延迟合并写）"
        );
        assert!(
            !REMOTE_FACADE_JS.contains("if (folded) continue;")
                && REMOTE_FACADE_CSS.contains(".pd-sess.fold{display:none}"),
            "收起的项目靠隐藏容器实现，不能再跳过建行（否则切不回来）"
        );
        assert!(
            REMOTE_FACADE_CSS.contains(".pd-ws .car{") && REMOTE_FACADE_CSS.contains(".pd-ws.fold .car{"),
            "折叠箭头要有样式（展开朝下、收起朝右）"
        );
    }

    /// 打开 App 就该被告知有新版本：壳推来更新的清单后自动弹窗，不必等人去点版本号。
    #[test]
    fn facade_update_sheet_pops_without_clicking() {
        assert!(
            REMOTE_FACADE_JS.contains("function autoNudge()"),
            "要有「发现新版本就弹」的自动响应"
        );
        assert!(
            REMOTE_FACADE_JS.contains("sessionStorage.getItem(SHOWN_KEY)"),
            "同一版本只弹一次，否则每次打开都弹"
        );
        assert!(
            REMOTE_FACADE_JS.contains("cmpVersion(info.version, VERSION) > 0"),
            "自动弹窗只认「清单版本比当前新」"
        );
        assert!(
            REMOTE_FACADE_JS.contains("waitTimer = setTimeout(step, 700);"),
            "点版本号没有新版本时要再等一会儿（壳的补推可能刚好到），别立刻说已是最新"
        );
    }

    /// 圆角属于中间那块 DSH 视窗，不属于抽屉：抽屉拉开后视窗靠抽屉那一侧的
    /// 上下两个角变圆，抽屉自己贴屏幕边保持直角。
    ///
    /// 0.3.98 把圆角画在抽屉上，结果圆角把抽屉自己咬掉一块、露出底下白页，
    /// 看起来像「白页被切了个角」，方向正好反了。这里改用两枚角楔：正方形
    /// 抠掉贴视窗那一侧的四分之一圆，挂在抽屉右缘外侧，拖动时跟着抽屉走。
    #[test]
    fn facade_viewport_rounds_its_left_corners_not_the_drawer() {
        assert!(
            REMOTE_FACADE_CSS.contains("#__pocket_drawer{"),
            "左侧抽屉那块规则还在，才谈得上「它自己保持直角」"
        );
        assert!(
            !REMOTE_FACADE_CSS.contains("border-radius:0 18px 18px 0"),
            "抽屉贴屏幕左缘、保持直角；圆角要画在正文视窗上"
        );
        assert!(
            REMOTE_FACADE_CSS.contains("radial-gradient(circle at 100% 100%,transparent 17.5px,var(--bar-solid) 18px)")
                && REMOTE_FACADE_CSS.contains("radial-gradient(circle at 100% 0,transparent 17.5px,var(--bar-solid) 18px)"),
            "视窗左上 / 左下两个圆角用角楔画：正方形抠掉四分之一圆，两个角楔的圆心分别在抽屉右缘的底端与顶端"
        );
        assert!(
            REMOTE_FACADE_CSS.contains("html.pd-open #__pocket_drawer::after")
                && REMOTE_FACADE_CSS.contains("html.pd-dock #__pocket_drawer::before"),
            "角楔只在抽屉拉开 / 横屏停靠时露出来，收起时贴着屏幕左缘不能有米色残影"
        );
        // 抽屉自己不能再裁子元素：角楔贴在右缘外侧（right:-18px），
        // 一旦规则里有 overflow:hidden 就会被切掉一半。
        let drawer_rule = REMOTE_FACADE_CSS
            .split("#__pocket_drawer{")
            .nth(1)
            .and_then(|rest| rest.split('}').next())
            .unwrap_or_default();
        assert!(
            !drawer_rule.contains("overflow:hidden"),
            "抽屉不能裁自己的子元素，否则右缘外侧那两枚角楔会被切掉"
        );
    }

    /// 右侧栏（积分面板）：贴右缘全高铺开，四角都是直角，关着时停在屏幕外。
    #[test]
    fn facade_right_drawer_keeps_square_corners() {
        assert!(
            REMOTE_FACADE_CSS.contains("#__pocket_credits{"),
            "右侧栏要有自己的面板规则"
        );
        assert!(
            !REMOTE_FACADE_CSS.contains("border-radius:20px 0 0 20px"),
            "右侧栏不圆角：面板是整块画布，圆角会在屏幕上切出缝"
        );
        assert!(
            REMOTE_FACADE_CSS.contains("transform:translateX(100%)"),
            "关着的右侧栏要停在屏幕右边外面，不能留一条边"
        );
        assert!(
            REMOTE_FACADE_CSS.contains("html.pd-rdraw #__pocket_bar,html.pd-rdraw #__pocket_top"),
            "顶底栏是 fixed 的，不跟 body 走，要单独位移"
        );
    }

    /// 右侧栏必须是推送式，跟左抽屉一样把正文让开，而不是压一层黑盖上去。
    /// 用户原话：两边都应该是把东西往旁边推。
    #[test]
    fn facade_right_drawer_pushes_the_page_aside() {
        assert!(
            REMOTE_FACADE_CSS.contains("html{--pd-rw:min(80vw,320px)}"),
            "右栏宽度要和左抽屉同口径，否则推开之后剩下那条缝没法用"
        );
        assert!(
            REMOTE_FACADE_CSS.contains("html.pd-rdraw{--pd-rslide:calc(-1 * var(--pd-rw))}"),
            "推送量只定义一次，跟手拖动时 JS 改同一个变量"
        );
        assert!(
            REMOTE_FACADE_CSS.contains("html.pd-rdraw body > *{transform:translateX(var(--pd-rslide))}"),
            "正文要真被推开，而不是被面板盖住"
        );
        assert!(
            REMOTE_FACADE_CSS.contains("html.pd-rdrag body > *"),
            "跟手时不能留那 0.2s 的补间，否则手指和面板之间拖出一条缝"
        );
        let cmask = REMOTE_FACADE_CSS
            .split("#__pocket_cmask{")
            .nth(1)
            .and_then(|rest| rest.split('}').next())
            .unwrap_or_default();
        assert!(
            cmask.contains("background:none"),
            "推送式不压暗：暗色遮罩会盖掉用户刚看的位置，也和左侧抽屉对不上"
        );
    }

    /// 面板搬成原生 View 之后：页面把开合、跟手、像素全交给 `PocketUI.right*`，
    /// 自己只留手势与数据口径。只有这样才能和左侧抽屉对称——原生面板铺满全高，
    /// 顶底栏跟着一起位移，而不是被藏掉。
    #[test]
    fn facade_right_drawer_hands_over_to_native_shell() {
        assert!(
            REMOTE_FACADE_JS.contains("function nativeRight()"),
            "要有一个「这条桥在不在」的判定入口，旧壳与桌面端才能走回网页版"
        );
        assert!(
            REMOTE_FACADE_JS.contains("typeof window.PocketUI.rightOpen === 'function'"),
            "只能按方法在不在判：桥对象由 MainActivity 注入，旧版本没有这个方法"
        );
        for call in [
            "nat.rightOpen()",
            "nat.rightDrag(Math.round(px))",
            "nat.rightSet(JSON.stringify(data))",
        ] {
            assert!(REMOTE_FACADE_JS.contains(call), "原生分支要调 {call}");
        }
        assert!(
            REMOTE_FACADE_JS.contains("document.documentElement.classList.add('pd-ncred')"),
            "面板由原生画时，页面里这一份要藏掉，否则两份同时可见"
        );
        // 类名有可能被页面自己的主题切换整串重写，所以内联样式也要上一条。
        assert!(
            REMOTE_FACADE_JS.contains("rDrawer.style.display = 'none'"),
            "网页版那份面板要用内联样式再藏一层，类名被重写时不会又冒出来盖住"
        );
        assert!(
            REMOTE_FACADE_JS.contains("rMask.style.display = 'none'"),
            "遮罩也要一起藏掉"
        );
        assert!(
            REMOTE_FACADE_CSS.contains("html.pd-ncred #__pocket_credits"),
            "藏的那条规则要真的存在"
        );
        assert!(
            REMOTE_FACADE_JS.contains("if (nativeRight()) return;"),
            "真原生面板下不许再藏顶底栏：它们要跟着正文一起位移"
        );
        // 返回键与面板上的 × 都是由原生直接关的，页面得能被回调清状态。
        assert!(
            REMOTE_FACADE_JS.contains("sync: function (open)"),
            "页面要提供 sync 供原生回调，否则原生关了它还以为开着，再拉会「点了没反应」"
        );
        assert!(
            REMOTE_FACADE_JS.contains("rOpen = !!open;"),
            "sync 要真的把开关状态写回去"
        );
        // 页面每 2 秒刷一次 at，若这边按 at|status 去重，原生收到的就是「每 2 秒整屏重建」，
        // 屏幕上表现为一直闪。去重改由原生按内容做（见 RightDrawerView 的 signature）。
        assert!(
            REMOTE_FACADE_JS.contains("rSig = 'live';"),
            "原生分支不要自己按时间戳去重，交给原生按内容比对"
        );
    }


    /// 右面板与左抽屉共用那一套：起手区、锁定、阈值、互斥都不再各写一遍，
    /// 只保留「怎么把位移画到右面板上」这一件它自己的事。
    #[test]
    fn facade_right_panel_shares_the_gesture() {
        assert!(
            !REMOTE_FACADE_JS.contains("RD_OPEN_RATIO"),
            "右面板不再有自己的阈值常量"
        );
        assert!(
            !REMOTE_FACADE_JS.contains("RD_SLOP_PX"),
            "横向锁定阈值也只有一份"
        );
        assert!(
            !REMOTE_FACADE_JS.contains("var rtouch"),
            "一次拖动只有一个 drag：不再存第二份拖动状态"
        );
        assert!(
            !REMOTE_FACADE_JS.contains("-RD_SLOP_PX * 4"),
            "轻扫兜底与 1/3 阈值互相矛盾，已删"
        );
        assert!(
            REMOTE_FACADE_JS.contains("function closeRight("),
            "遮罩 / 返回键 / 右滑三条路都要走同一个收起函数"
        );
        assert!(
            REMOTE_FACADE_JS.contains("function setRightDrag("),
            "跟手拖动要把位移实时写进面板 transform"
        );
        assert!(
            REMOTE_FACADE_JS.contains("if (side === PANEL_LEFT) clearDrag(); else clearRightDrag();"),
            "收回内联位移也只留一个入口"
        );
    }

    /// 积分数值来自 dsh-connect-credits 发布到 window 的快照；面板开着时按 at 轮询刷新。
    #[test]
    fn facade_right_drawer_reads_credits_snapshot() {
        assert!(
            REMOTE_FACADE_JS.contains("window.__DCC_CREDITS__"),
            "积分数据只能读插件写的全局快照，抽屉里不该自己再拉一遍接口"
        );
        assert!(
            REMOTE_FACADE_JS.contains("var RD_CREDITS_MS = 2000;"),
            "面板开着时要按秒级轮询 at，数据一变就重画"
        );
        assert!(
            REMOTE_FACADE_JS.contains("还没有读到积分数据"),
            "插件没装 / 没加载完要给可见说明，不能留一块空白"
        );
        assert!(
            !REMOTE_FACADE_JS.contains("rCloseBtn"),
            "B 版双章节不设 × 关闭按钮：关闭交给遮罩 / 宿主 toggle / 拖拽"
        );
        assert!(
            REMOTE_FACADE_JS.contains("pr-stitle") && REMOTE_FACADE_JS.contains("pr-dash"),
            "产物与积分是两块同级章节：各带陶土短线 + 标题行"
        );
    }

    /// 面板内容只建一次：快照每 2 秒换一个新 `at`，整块清空重画会让正在滚的列表跳一下，
    /// 节点多了还会卡。所以节点留着、只改文字，滚动期间干脆跳过这一拍。
    #[test]
    fn facade_right_drawer_updates_in_place() {
        assert!(
            REMOTE_FACADE_JS.contains("function patchCredits("),
            "要有「骨架在、只改文字」的那条路，否则每次刷新都是重建"
        );
        assert!(
            REMOTE_FACADE_JS.contains("if (patchCredits(data))"),
            "刷新先走就地更新，失败才退回重建骨架"
        );
        assert!(
            REMOTE_FACADE_JS.matches("rBody.textContent = ''").count() <= 2,
            "整块清空只允许出现在两条重建路径（空态、渠道数变了）；普通刷新清空就是卡顿来源"
        );
        assert!(
            REMOTE_FACADE_JS.contains("function setText("),
            "要有一处「文字没变就不赋值」的写入器"
        );
        assert!(
            REMOTE_FACADE_JS.contains("rBody.addEventListener('scroll'"),
            "要记录滚动时刻，滚动期间跳过自动刷新"
        );
        assert!(
            REMOTE_FACADE_JS.contains("Date.now() - rScrollAt"),
            "跳过判据按「距上次滚动多久」算，不能只看一眼标志位"
        );
    }

    /// 面板上下留白必须是 0：WebView 已被原生让出系统栏，视口顶端就在状态栏下沿。
    /// 再叠一次 inset / env() 就是重复计算，真机上表现为面板顶上平白空掉一大块。
    #[test]
    fn facade_right_drawer_has_no_double_inset() {
        let panel = REMOTE_FACADE_CSS
            .split("#__pocket_credits{")
            .nth(1)
            .and_then(|rest| rest.split('}').next())
            .unwrap_or_default();
        assert!(
            panel.contains("padding:0;"),
            "面板上下不留白：视口已经让过系统栏了"
        );
        assert!(
            !panel.contains("safe-area-inset"),
            "面板不该再读 env(safe-area-inset-*)：WebView 的视口已在状态栏下沿，再叠一次就是那块空白"
        );
        assert!(
            !panel.contains("var(--pr-top"),
            "面板不该再吃原生喂的 inset 变量，同理会叠成两倍留白"
        );
        assert!(
            !REMOTE_FACADE_JS.contains("--pr-top"),
            "喂 inset 的那条路整条去掉，别留着变量却没人读"
        );
    }

    /// 抽屉里的滚动条永久不显示（用户明确要求）：只剩内容在滚。
    #[test]
    fn facade_drawer_scrollbars_are_hidden() {
        assert!(
            REMOTE_FACADE_CSS.contains("#__pocket_drawer .pd-body::-webkit-scrollbar"),
            "左侧抽屉的滚动条要藏掉"
        );
        assert!(
            REMOTE_FACADE_CSS.contains(".pr-body::-webkit-scrollbar"),
            "右侧栏的滚动条也要藏掉"
        );
        assert!(
            REMOTE_FACADE_CSS.contains("scrollbar-width:none"),
            "Firefox 那条路用 scrollbar-width:none，只写 webkit 不够"
        );
    }

    /// 松手规则是**不对称**的：关着时要够过 1/3 才算拉出来，开着时往回收方向一推就收。
    /// 两边都要求 1/3，用户就得划两三次才关得掉；两边都一推就开/关，抽屉会变得一碰就跑。
    #[test]
    fn facade_drawer_closes_on_a_push_back() {
        assert!(
            REMOTE_FACADE_JS.contains("next = wantOpen || dx === 0;"),
            "开着时往回收方向一推就收，只有手势被取消（dx=0）才停在开"
        );
        assert!(
            REMOTE_FACADE_JS.contains("next = wantOpen && Math.abs(dx) > limit;"),
            "关着时才要求够过阈值，且必须是最新方向的位移"
        );
    }

    /// 跟手位移按屏幕坐标量。正文会跟着抽屉一起被推开（applyShift 平移 webView），
    /// 客户端坐标随之缩水：用 clientX 求位移时手指走 1 份只读到半份，右侧面板永远够不到
    /// 1/3 阈值，松手就回弹——真机上表现为「拖到一半就拖不动、自己往回跑」。
    #[test]
    fn facade_gesture_measures_screen_coordinates() {
        assert!(
            REMOTE_FACADE_JS.contains("var dx = t.screenX - drag.x;"),
            "位移要用屏幕横坐标之差：正文被推开时 clientX 会跟着缩水，跟手只剩一半"
        );
        assert!(
            !REMOTE_FACADE_JS.contains("t.clientX - drag.x"),
            "不要退回 clientX，那是被正文推送带偏的坐标系"
        );
        assert!(
            REMOTE_FACADE_JS.contains("x: ev.touches[0].screenX"),
            "起点也必须取屏幕坐标，两端同口径"
        );
    }

    /// 一侧露出一点，另一侧就不接手势：半开的板不算「关着」，否则同一下拉会先把它推回，
    /// 再被当成另一侧的开手势，看着就是两块板一起动。
    #[test]
    fn facade_visible_panel_owns_the_gesture() {
        assert!(
            REMOTE_FACADE_JS.contains("var shownLeft = 0;"),
            "要记左板当前露出多少像素"
        );
        assert!(
            REMOTE_FACADE_JS.contains("var shownRight = 0;"),
            "要记右板当前露出多少像素"
        );
        assert!(
            REMOTE_FACADE_JS.contains("if (shownLeft > 1) return PANEL_LEFT;"),
            "左板只要露出一点，手势就归左板"
        );
        assert!(
            REMOTE_FACADE_JS.contains("if (shownRight > 1) return PANEL_RIGHT;"),
            "右板只要露出一点，手势就归右板"
        );
    }

    /// 清单复查间隔要短到「刚发版之后点检查更新也说得准」：几小时一次等于永远滞后。
    #[test]
    fn update_check_interval_is_minutes() {
        assert!(
            UPDATE_CHECK_SECS <= 5 * 60,
            "复查间隔 {UPDATE_CHECK_SECS}s 太长：刚发版时抽屉里会说「已是最新」"
        );
        assert!(
            UPDATE_CHECK_SECS >= 60,
            "复查间隔 {UPDATE_CHECK_SECS}s 太短，等于对清单服务器轮询"
        );
    }

    /// 心跳窗口是环形缓冲：超过 BEAT_WINDOW 就丢最旧的那几格，不能无限长。
    #[test]
    fn beat_push_keeps_window_and_drops_oldest() {
        let mut beat: Vec<BeatSample> = Vec::new();
        for i in 0..(BEAT_WINDOW as u64 + 5) {
            beat_push(&mut beat, sample_at(i, Some(5)));
        }
        assert_eq!(beat.len(), BEAT_WINDOW, "窗口长度必须封顶");
        assert_eq!(beat[0].at, 5, "挤掉的应是最旧的五格");
        assert_eq!(beat[BEAT_WINDOW - 1].at, BEAT_WINDOW as u64 + 4, "最后一格是最新那一次");
    }

    /// 三档由延迟断定：≤BEAT_FAST_MS 畅通，更高是延时高，探不通是不通。
    #[test]
    fn beat_sample_levels_follow_latency() {
        let mut st = LineStatus { reachable: true, ms: 5, channel: "lan".into(), lan_ok: true, lan_ms: 5, ..Default::default() };
        let fast = beat_sample(&st, 1);
        assert_eq!(fast.level, BEAT_FAST, "5ms 是畅通");
        assert_eq!(fast.ms, Some(5));
        assert_eq!(fast.ch, "lan");

        st.lan_ms = BEAT_FAST_MS + 1;
        st.ms = BEAT_FAST_MS + 1;
        assert_eq!(beat_sample(&st, 2).level, BEAT_SLOW, "刚过阈值就该算延时高");

        st.reachable = false;
        st.channel = "offline".into();
        let down = beat_sample(&st, 3);
        assert_eq!(down.level, BEAT_DOWN, "探不通是不通");
        assert_eq!(down.ms, None, "不通没有延迟可写，留 null");
        assert_eq!(down.ch, "offline");
    }

    /// connect_to 会把 reachable=true 且 ms=0 写进来（还没量到延迟）。
    /// 0ms 不能在心跳条上显示成「极快」，必须留 null。
    #[test]
    fn beat_sample_zero_ms_keeps_none() {
        let st = LineStatus { reachable: true, ms: 0, channel: "lan".into(), ..Default::default() };
        let sample = beat_sample(&st, 9);
        assert_eq!(sample.ms, None, "reachable=true 但 ms=0 时不能显示延迟");
    }

    /// 三处探完都要记一格：看门狗、手动重探、整轮重探共用 store_probe。
    #[test]
    fn store_probe_appends_sample_and_keeps_history() {
        let mut st = AppState::default();
        let mut first = LineStatus { reachable: true, ms: 5, channel: "lan".into(), lan_ok: true, lan_ms: 5, ..Default::default() };
        first.beat = Vec::new();
        let s1 = reserve_probe_seq(&mut st);
        let s2 = reserve_probe_seq(&mut st);
        store_probe(&mut st, "s1", first.clone(), s1);
        store_probe(&mut st, "s1", first.clone(), s2);
        let beat = &st.status.get("s1").unwrap().beat;
        assert_eq!(beat.len(), 2, "每次探测记一格，且不能把上一次覆盖掉");
        assert_eq!(beat[1].level, BEAT_FAST);
    }

    /// 网络 I/O 在锁外，慢的旧探测可能比新探测晚写回。
    /// 序号小的结果不能覆盖序号大的，否则界面从「通」倒退回「不通」。
    #[test]
    fn stale_probe_write_does_not_overwrite_newer_status() {
        let mut st = AppState::default();
        let fresh = LineStatus { reachable: true, ms: 5, channel: "lan".into(), lan_ok: true, lan_ms: 5, ..Default::default() };
        let stale = LineStatus { reachable: false, ms: 0, channel: "wan".into(), ..Default::default() };
        // 后启动的探测（序号 2）先写回
        store_probe(&mut st, "s1", fresh, 2);
        // 先启动的探测（序号 1）后写回，不能把新结果改掉
        store_probe(&mut st, "s1", stale, 1);
        let cur = st.status.get("s1").unwrap();
        assert!(cur.reachable, "旧序号不能把刚探通的结果改回不通");
        assert_eq!(cur.channel, "lan", "旧序号不能覆盖新结果的线路");
        // 更新的序号仍能正常写回
        let newer = LineStatus { reachable: true, ms: 9, channel: "wan".into(), ..Default::default() };
        store_probe(&mut st, "s1", newer, 3);
        assert_eq!(st.status.get("s1").unwrap().channel, "wan");
    }

    /// 「纯链路延时」只量 TCP 握手那一圈：DNS 解析在计时前做完，
    /// 握手之后立刻关连接，不发 HTTP、不做 TLS。返回的是这一段往返的毫秒数。
    #[test]
    fn tcp_connect_ms_measures_a_listening_port() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let addr = listener.local_addr().unwrap();

        let ms = tcp_connect_ms(&format!("http://{addr}"));

        assert!(ms.is_some(), "本机有监听，应该量到耗时");
        // 真连上过才算：只算地址不连接也会得到一个「成功」，那测的就不是链路。
        let mut accepted = false;
        for _ in 0..100 {
            if listener.accept().is_ok() {
                accepted = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(accepted, "返回耗时前必须真的建立了连接");
    }

    /// 解析不出主机、或端口没人听时返回 None——面板据此写「—」，
    /// 不能写 0 ms，0 ms 看起来像「快到不用时间」。
    ///
    /// 这里不用「域名不存在」做用例：本机常挂 DNS 劫持式的代理（TUN/Clash），
    /// 任何域名都能解析到假网段，连接还会「成功」——那样的断言在本机能过、
    /// 换一台机器就红。用本机一个先绑后放的端口，拒绝连接是确定行为。
    #[test]
    fn tcp_connect_ms_returns_none_when_host_is_unusable() {
        assert_eq!(tcp_connect_ms(""), None);
        let closed_port = {
            let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            l.local_addr().unwrap().port()
        };
        assert_eq!(tcp_connect_ms(&format!("http://127.0.0.1:{closed_port}")), None, "没人听的端口必须给 None");
    }

    #[test]
    fn host_port_of_parses_default_and_explicit_port() {
        assert_eq!(host_port_of("https://a.example.com/x?y=1"), Some(("a.example.com".to_string(), 443)));
        assert_eq!(host_port_of("https://a.example.com:8443/x"), Some(("a.example.com".to_string(), 8443)));
        assert_eq!(host_port_of("http://127.0.0.1:3081"), Some(("127.0.0.1".to_string(), 3081)));
        assert_eq!(host_port_of(""), None);
    }

    /// 线上形状：camelCase，探不通时 ms 是 null 而不是 0（0ms 会被读成「极快」）。
    #[test]
    fn beat_sample_serializes_camel_case() {
        let down = BeatSample { at: 7, ms: None, ch: "offline".into(), level: BEAT_DOWN };
        assert_eq!(
            serde_json::to_string(&down).unwrap(),
            r#"{"at":7,"ms":null,"ch":"offline","level":0}"#,
        );
    }

    // ---------- WebView 复核回写（H4，先红后绿） ----------

    fn state_with_server(id: &str, base: LineStatus) -> AppState {
        let mut st = AppState::default();
        st.servers.push(Server { id: id.into(), ..Default::default() });
        st.status.insert(id.into(), base);
        st
    }

    /// 非法 id 必须返回 Err，且不写任何状态。
    #[test]
    fn webview_fallback_rejects_unknown_id() {
        let mut st = AppState::default();
        let patch = ProbeStatusPatch { reachable: true, channel: "lan".into(), ..Default::default() };
        let r = apply_webview_fallback(&mut st, "nope", patch);
        assert!(r.is_err(), "不存在的 id 必须返回 Err");
        assert!(st.status.is_empty(), "非法 id 不许写任何状态");
    }

    /// 合法回写只覆盖白名单字段；不在白名单里的字段（心跳窗口）由基底保留，不被污染。
    #[test]
    fn webview_fallback_overrides_only_whitelisted_fields() {
        let base = LineStatus {
            channel: "offline".into(), reachable: false, ms: 0,
            lan_ok: false, lan_ms: 0, wan_ok: false, wan_ms: 0,
            lan_note: "原内网备注".into(), wan_note: "原公网备注".into(),
            lan_conn_ms: None, wan_conn_ms: None,
            tailcat_ok: false, tailcat_ms: 0, tailcat_note: String::new(),
            tailcat_conn_ms: None, tailcat_base: String::new(),
            plugin_rev: String::new(),
            beat: vec![sample_at(1, Some(7))],
            switching: false,
        };
        let mut st = state_with_server("s1", base);
        // 前端塞进来的 evil 与 beat 都不在白名单结构里，serde 必须丢弃：
        // beat 尤其不能被页面整表替换，否则心跳历史会被清空。
        let patch: ProbeStatusPatch = serde_json::from_str(
            r#"{"channel":"lan","reachable":true,"ms":12,"lanOk":true,"lanMs":12,"wanNote":"WebView 可达","evil":"x","beat":[{"at":999,"ms":1,"ch":"lan","level":2}]}"#,
        ).unwrap();
        let out = apply_webview_fallback(&mut st, "s1", patch).unwrap();
        assert!(out.lan_ok && out.lan_ms == 12, "白名单字段应被覆盖");
        assert_eq!(out.channel, "lan");
        assert_eq!(out.reachable, true);
        assert_eq!(out.ms, 12);
        assert_eq!(out.wan_note, "WebView 可达", "带了的白名单字段应被覆盖");
        // 基底里那一格必须还在，且新回写记了一格；页面传来的 beat 没进来。
        let beat = &st.status.get("s1").unwrap().beat;
        assert_eq!(beat.len(), 2, "回写也要记一格，且保留历史");
        assert_eq!(beat[0].at, 1, "基底的历史心跳不能被页面注入的 beat 覆盖");
    }

    /// 回写参与 H7 序号仲裁：旧序号不能覆盖已写回的新探测。
    #[test]
    fn webview_fallback_respects_probe_seq_arbitration() {
        let mut st = AppState::default();
        st.servers.push(Server { id: "s1".into(), ..Default::default() });
        let fresh = LineStatus { reachable: true, ms: 5, channel: "wan".into(), ..Default::default() };
        store_probe(&mut st, "s1", fresh, 100); // 新探测用高序号写回
        st.probe_seq_next = 0; // 让本次回写领到的序号（1）小于已写回的 100
        let patch = ProbeStatusPatch { channel: "lan".into(), reachable: true, ms: 9, ..Default::default() };
        let out = apply_webview_fallback(&mut st, "s1", patch).unwrap();
        assert_eq!(out.channel, "wan", "旧序号回写不能把新探测覆盖掉");
        assert_eq!(st.status.get("s1").unwrap().channel, "wan");
    }

    fn sample_at(at: u64, ms: Option<u64>) -> BeatSample {
        BeatSample { at, ms, ch: "lan".into(), level: BEAT_FAST }
    }

    // ---------- NavTarget SSOT：一次写入，派生对齐，序号单调 ----------

    fn nav_shared() -> Shared {
        let shared = Shared::default();
        {
            let mut st = shared.lock().unwrap();
            for id in ["s-a", "s-b"] {
                st.servers.push(Server {
                    id: id.into(),
                    name: id.into(),
                    lan_url: format!("http://192.168.1.10:3081"),
                    wan_url: format!("https://{id}.dsh-pocket.test:8443"),
                    lan_pin: "12345678".into(),
                    ..Default::default()
                });
            }
        }
        shared
    }

    #[test]
    fn nav_target_is_the_single_writer_of_active_and_seq() {
        let shared = nav_shared();
        let s1 = set_nav_target(
            &shared, "s-a".into(), "sess-1".into(), "ws-1".into(),
            "lan".into(), 47821, "http://127.0.0.1:47821/?token=x".into(),
        );
        let s2 = set_nav_target(
            &shared, "s-b".into(), "sess-2".into(), "".into(),
            "relay".into(), 47822, "http://127.0.0.2:47822/?token=y".into(),
        );
        assert_eq!(s1, 1, "第一次导航序号从 1 起");
        assert_eq!(s2, 2, "序号单调递增，且跨机器不重置");
        let st = shared.lock().unwrap();
        let t = st.nav_target.as_ref().unwrap();
        assert_eq!(t.seq, s2, "权威存的是最新一次导航");
        assert_eq!(t.server_id, "s-b");
        assert_eq!(t.session_id, "sess-2");
        assert_eq!(t.relay_port, 47822);
        // active 是派生只读缓存：写权只在 set_nav_target，值必须和权威对齐。
        assert_eq!(st.active, Some(("s-b".into(), "relay".into())));
    }

    #[test]
    fn nav_state_payload_reports_consistent_when_derived_matches_authority() {
        let shared = nav_shared();
        set_nav_target(
            &shared, "s-a".into(), "sess-1".into(), "".into(),
            "lan".into(), 47821, "http://127.0.0.1:47821/".into(),
        );
        let v = nav_state_payload(&shared);
        assert_eq!(v["consistent"], true, "派生与权威对齐时应报一致");
        assert_eq!(v["seq"], 1);
        assert_eq!(v["authority"]["serverId"], "s-a");
        assert_eq!(v["active"][0], "s-a");
        assert_eq!(v["relayPort"], 47821);
    }

    #[test]
    fn nav_state_payload_detects_drift_between_authority_and_active() {
        let shared = nav_shared();
        set_nav_target(
            &shared, "s-a".into(), "sess-1".into(), "".into(),
            "lan".into(), 47821, "http://127.0.0.1:47821/".into(),
        );
        // 人为制造派生漂移：模拟「有人绕过唯一写入口改了 active」。
        {
            let mut st = shared.lock().unwrap();
            st.active = Some(("s-b".into(), "lan".into()));
        }
        let v = nav_state_payload(&shared);
        assert_eq!(v["consistent"], false, "权威与 active 不一致必须被验证钩子抓到");
    }

    #[test]
    fn nav_ack_ignores_stale_seq() {
        let shared = nav_shared();
        set_nav_target(&shared, "s-a".into(), "s1".into(), "".into(), "lan".into(), 0, "".into());
        set_nav_target(&shared, "s-a".into(), "s2".into(), "".into(), "lan".into(), 0, "".into());
        note_nav_ack(&shared, 2);
        note_nav_ack(&shared, 1); // 迟到的一版回执
        let st = shared.lock().unwrap();
        assert_eq!(st.nav_acked_seq, 2, "旧回执不能把确认序号倒退");
    }

    #[test]
    fn stale_pending_is_dropped_instead_of_hijacking_new_navigation() {
        let mut st = AppState::default();
        // 手机 pending label 恒为 "main"：两次点击共用同一个 key。
        st.pending_sessions.insert("main".into(), "sess-old".into());
        st.pending_seq.insert("main".into(), 1);
        // 权威已经是第二次导航（seq=2），旧页面这次加载才姗姗来迟。
        st.nav_target = Some(NavTarget {
            seq: 2, server_id: "s-b".into(), session_id: "sess-new".into(),
            workspace: String::new(), channel: "lan".into(), relay_port: 0, url: String::new(),
        });
        assert_eq!(session_for_page_load(&mut st, "main"), None, "旧 seq 的待办不能被消费");
        assert!(st.pending_sessions.is_empty(), "陈旧待办要被清掉，避免下次误命中");
    }

    #[test]
    fn fresh_pending_is_consumed_normally() {
        let mut st = AppState::default();
        st.pending_sessions.insert("main".into(), "sess-1".into());
        st.pending_seq.insert("main".into(), 1);
        st.nav_target = Some(NavTarget {
            seq: 1, server_id: "s-a".into(), session_id: "sess-1".into(),
            workspace: String::new(), channel: "lan".into(), relay_port: 0, url: String::new(),
        });
        assert_eq!(session_for_page_load(&mut st, "main").as_deref(), Some("sess-1"));
        assert!(st.pending_sessions.is_empty(), "正常待办取走即删");
    }
}
