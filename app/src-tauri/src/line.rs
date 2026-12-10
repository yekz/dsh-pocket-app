//! 连接线路的统一抽象。
//!
//! 三条线路——内网、中转、Tailcat——对上层是同一件事：「一个 HTTP 入口 + 一个密码，
//! 能通就报延迟」。以前它们是并列字段（lan_ok/lan_ms/lan_note/lan_conn_ms 加 wan 一套），
//! 加第三条线就要再抄八字段，每个判断点还要写一遍 `if lan … else if wan …`。
//!
//! 这里把它们收成 `LineId` + `LineAdapter`：加一条线＝写一个 adapter 并注册进
//! [`lines_for`]，探测、选线、显示都走同一套。上层只认 `LineId`，不再认具体线路。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::{
    is_loopback_base, probe_detail, probe_detail_with, tcp_connect_ms, Server,
    PROBE_TIMEOUT_WAN_MS,
};

/// 线路标识。序列化成 `"lan"` / `"relay"` / `"tailcat"`，
/// 桥、Kotlin、网页都用这三个字符串认线路。
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LineId {
    /// 内网直连：手机与电脑在同一个 Wi-Fi / 有线网络。
    Lan,
    /// 中转：出公网再绕回来（自建 relay 或 Cloudflare 隧道）。
    Relay,
    /// Tailcat 点对点直连：手机 App 内实现客户端，电脑端起助手。
    Tailcat,
}

impl LineId {
    /// 全部线路，按展示顺序：内网、中转、Tailcat。
    pub const ALL: [LineId; 3] = [LineId::Lan, LineId::Relay, LineId::Tailcat];

    /// 选线优先级：内网最快，其次 Tailcat 直连，最后才走中转。
    pub const PREFERENCE: [LineId; 3] = [LineId::Lan, LineId::Tailcat, LineId::Relay];

    pub fn as_str(self) -> &'static str {
        match self {
            LineId::Lan => "lan",
            LineId::Relay => "relay",
            LineId::Tailcat => "tailcat",
        }
    }

    /// 用户可见名字。三种称呼固定：内网、中转、Tailcat，按当前语言从 i18n 取。
    pub fn label(self) -> String {
        let key = match self {
            LineId::Lan => "内网",
            LineId::Relay => "中转",
            LineId::Tailcat => "Tailcat",
        };
        crate::generated::i18n::t(key, &[])
    }

    /// 抽屉胶囊里的缩写。中文短名走 i18n，其他语言沿用线路名首字。
    pub fn short(self) -> String {
        let label = self.label();
        if crate::generated::i18n::current_lang() == "zh" {
            crate::generated::i18n::t(match self {
                LineId::Lan => "内",
                LineId::Relay => "转",
                LineId::Tailcat => "T",
            }, &[])
        } else {
            label.chars().next().unwrap_or('?').to_uppercase().to_string()
        }
    }

    /// 从线上名字还原。认不出就返回 None——调用方据此丢弃脏数据，不猜。
    ///
    /// 兼容旧的 `wan` wire 名：老版本地址簿/active 状态里可能还存着它，
    /// 那就是今天的「中转」。新写入一律用 `relay`，这里只是读旧的容错。
    pub fn parse(text: &str) -> Option<LineId> {
        match text {
            "lan" => Some(LineId::Lan),
            "relay" | "wan" => Some(LineId::Relay),
            "tailcat" => Some(LineId::Tailcat),
            _ => None,
        }
    }
}

/// 一条线路这一次的探测结果。
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LineProbe {
    /// 这次通没通。
    pub ok: bool,
    /// 完整请求耗时（含 TLS + HTTP）。不通时是 0。
    pub ms: u64,
    /// 不通的原因；通了留空。
    pub note: String,
    /// 纯链路延时：只量 TCP 握手，不含 TLS、不含 HTTP。
    /// 量不到是 `None`（回环地址不量，回环是 0 ms 没有信息量），界面写「—」不写 0。
    pub conn_ms: Option<u64>,
    /// 电脑端插件集合的版本哈希（代理在 `?pocket-check=1` 上带回）。老版本插件给空串。
    pub plugin_rev: String,
}

/// Tailcat 直连隧道的当前状态。客户端在 Kotlin 侧（那是 Kotlin 库），
/// Rust 只读它上报的结果，不自己起隧道。
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TailcatState {
    /// 隧道通没通（客户端已连上对端）。
    pub connected: bool,
    /// 本机转发端口：Kotlin 在回环上开一个口转发进隧道。0＝没起。
    pub local_port: u16,
    /// 走的是直连还是中转回退：`direct` / `relay` / `idle`。
    pub path: String,
    /// 连不上时的原因。
    pub error: String,
    /// 当前隧道连着的电脑地址（TailcatBridge 上报的 tailcatUrl）。
    /// 一台手机可能同时给多台电脑各开一条隧道；Rust 用它把回环口归给正确的电脑。
    pub address: String,
}

/// 一次探测需要的环境。
pub struct ProbeCtx<'a> {
    /// 手机现在有没有 Wi-Fi / 有线。内网线路据此决定要不要探。
    pub lan_capable: bool,
    /// Tailcat 当前状态。
    pub tailcat: &'a TailcatState,
}

/// 一条线路。
///
/// 加新线路只要实现这个 trait 并注册进 [`lines_for`]：探测、跳过、入口、密码
/// 都在这一处说清，上层不再写按线路分支的 if。
///
/// 要 `Send + Sync`：整轮探测是三条线并发跑的，`measure_all` 会把 `&dyn` 交给多个线程。
pub trait LineAdapter: Send + Sync {
    fn id(&self) -> LineId;

    /// 这条线的 HTTP 入口。None＝没配置或还没就绪，本轮跳过。
    fn entry(&self, ctx: &ProbeCtx) -> Option<String>;

    /// 这条线的密码。空串＝不需要密码。
    fn pin(&self, _ctx: &ProbeCtx) -> String {
        String::new()
    }

    /// 该跳过的理由（比如手机没连 Wi-Fi）。有理由就不探网，直接记失败并写明原因。
    fn skip(&self, _ctx: &ProbeCtx) -> Option<String> {
        None
    }

    /// 真的探一次。
    fn probe(&self, ctx: &ProbeCtx) -> LineProbe;

    /// 探一次，把「该跳过」也算成一次结果：跳过的线记失败并写明原因。
    ///
    /// 上层只调这个，不用先问 skip 再问 probe，避免两处判断走岔。
    fn measure(&self, ctx: &ProbeCtx) -> LineProbe {
        if let Some(note) = self.skip(ctx) {
            return LineProbe {
                ok: false,
                ms: 0,
                note,
                conn_ms: None,
                plugin_rev: String::new(),
            };
        }
        self.probe(ctx)
    }
}

/// 内网线路。
struct LanLine {
    entry: String,
    pin: String,
}

impl LineAdapter for LanLine {
    fn id(&self) -> LineId {
        LineId::Lan
    }

    fn entry(&self, _ctx: &ProbeCtx) -> Option<String> {
        (!self.entry.trim().is_empty()).then(|| self.entry.clone())
    }

    fn pin(&self, _ctx: &ProbeCtx) -> String {
        self.pin.clone()
    }

    fn skip(&self, ctx: &ProbeCtx) -> Option<String> {
        // 手机在蜂窝上时内网注定不可达，直接判失败，省掉一次超时。
        (!ctx.lan_capable).then(|| crate::lan_no_wifi_note())
    }

    fn probe(&self, ctx: &ProbeCtx) -> LineProbe {
        match self.entry(ctx) {
            Some(url) => http_probe(&url, &self.pin(ctx)),
            None => LineProbe::default(),
        }
    }
}

/// 中转线路（原来的「公网」）。
struct RelayLine {
    entry: String,
    pin: String,
}

impl LineAdapter for RelayLine {
    fn id(&self) -> LineId {
        LineId::Relay
    }

    fn entry(&self, _ctx: &ProbeCtx) -> Option<String> {
        (!self.entry.trim().is_empty()).then(|| self.entry.clone())
    }

    fn pin(&self, _ctx: &ProbeCtx) -> String {
        self.pin.clone()
    }

    fn probe(&self, ctx: &ProbeCtx) -> LineProbe {
        match self.entry(ctx) {
            Some(url) => http_probe(&url, &self.pin(ctx)),
            None => LineProbe::default(),
        }
    }
}

/// Tailcat 直连线路。
///
/// 入口是 Kotlin 侧在回环上开的转发端口，所以「连上了」之后它长得和内网一模一样，
/// 上层不必知道流量其实进了隧道。
struct TailcatLine {
    address: String,
    /// 隧道流量在代理眼里算公网入口，所以带的是中转那套密码。
    pin: String,
}

impl LineAdapter for TailcatLine {
    fn id(&self) -> LineId {
        LineId::Tailcat
    }

    fn entry(&self, ctx: &ProbeCtx) -> Option<String> {
        let st = ctx.tailcat;
        (st.connected && st.local_port > 0).then(|| format!("http://127.0.0.1:{}", st.local_port))
    }

    fn pin(&self, _ctx: &ProbeCtx) -> String {
        self.pin.clone()
    }

    fn skip(&self, ctx: &ProbeCtx) -> Option<String> {
        if self.address.trim().is_empty() {
            return Some(crate::generated::i18n::t("没配置 Tailcat 地址", &[]));
        }
        let st = ctx.tailcat;
        if !st.connected {
            let reason = st.error.trim();
            return Some(if reason.is_empty() {
                crate::generated::i18n::t("Tailcat 未连接", &[])
            } else {
                reason.to_string()
            });
        }
        if st.local_port == 0 {
            return Some(crate::generated::i18n::t("Tailcat 转发端口没起来", &[]));
        }
        None
    }

    fn probe(&self, ctx: &ProbeCtx) -> LineProbe {
        match self.entry(ctx) {
            // 回环入口量不出链路延时，`http_probe_with` 里会跳过 tcp_connect_ms。
            //
            // 超时按公网那档给：入口虽然是 127.0.0.1，背后是隧道。按内网 800ms 判，
            // 隧道一慢就被判成超时，`ok` 翻一次就触发一次换线——那正是「中转和
            // Tailcat 谁快切谁」的抖动来源之一。
            Some(url) => http_probe_with(&url, &self.pin(ctx), Some(PROBE_TIMEOUT_WAN_MS)),
            None => LineProbe::default(),
        }
    }
}

/// 按一台电脑的地址簿造出全部线路。
///
/// 返回顺序＝[`LineId::PREFERENCE`]，调用方按这个顺序试，第一条通的就用。
pub fn lines_for(server: &Server) -> Vec<Box<dyn LineAdapter>> {
    vec![
        Box::new(LanLine {
            entry: server.lan_url.clone(),
            pin: server.lan_pin.clone(),
        }),
        Box::new(TailcatLine {
            address: server.tailcat_url.clone(),
            pin: server.wan_pin.clone(),
        }),
        Box::new(RelayLine {
            entry: server.wan_url.clone(),
            pin: server.wan_pin.clone(),
        }),
    ]
}

/// 探一个 HTTP 入口：完整请求耗时 + 纯链路延时。
fn http_probe(entry: &str, pin: &str) -> LineProbe {
    http_probe_with(entry, pin, None)
}

/// 同上，但可以指定探测超时。`None` 表示按入口地址自动选（内网 800ms / 公网 3000ms）。
fn http_probe_with(entry: &str, pin: &str, timeout_ms: Option<u64>) -> LineProbe {
    let (ok, ms, _code, note, plugin_rev) = match timeout_ms {
        Some(timeout) => probe_detail_with(entry, pin, timeout),
        None => probe_detail(entry, pin),
    };
    let conn_ms = if is_loopback_base(entry) {
        None
    } else {
        tcp_connect_ms(entry)
    };
    LineProbe {
        ok,
        ms,
        note,
        conn_ms,
        plugin_rev,
    }
}

/// 一次整轮探测的结果：每条线一格。
pub type LineProbes = BTreeMap<LineId, LineProbe>;

/// 按优先级把整轮探测跑完。
///
/// 三条线并发探——串行会让一轮最坏耗时变成三条超时相加，比轮询间隔还长。
pub fn measure_all(lines: &[Box<dyn LineAdapter>], ctx: &ProbeCtx) -> LineProbes {
    let mut out = LineProbes::new();
    std::thread::scope(|scope| {
        let handles: Vec<_> = lines
            .iter()
            .map(|line| {
                let id = line.id();
                scope.spawn(move || (id, line.measure(ctx)))
            })
            .collect();
        for handle in handles {
            let (id, probe) = handle.join().unwrap_or_default_pair();
            out.insert(id, probe);
        }
    });
    out
}

/// `join` 失败时给一对空值，别让一条线的 panic 带走整轮探测。
trait OrEmptyPair {
    fn unwrap_or_default_pair(self) -> (LineId, LineProbe);
}

impl OrEmptyPair for Result<(LineId, LineProbe), Box<dyn std::any::Any + Send>> {
    fn unwrap_or_default_pair(self) -> (LineId, LineProbe) {
        match self {
            Ok(pair) => pair,
            // 线程 panic 的线路记成没配置：宁可少一条线，不要整轮丢状态。
            Err(_) => (LineId::Lan, LineProbe::default()),
        }
    }
}

/// 从整轮结果里挑首选线路：按 [`LineId::PREFERENCE`] 取第一条通的。
pub fn pick_channel(probes: &LineProbes) -> Option<LineId> {
    LineId::PREFERENCE
        .iter()
        .copied()
        .find(|id| probes.get(id).map(|p| p.ok).unwrap_or(false))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx(tailcat: &TailcatState, lan_capable: bool) -> ProbeCtx<'_> {
        ProbeCtx {
            lan_capable,
            tailcat,
        }
    }

    fn server() -> Server {
        Server {
            id: "s1".into(),
            name: "台式机".into(),
            lan_url: "http://192.168.1.9:3081".into(),
            lan_pin: "lanpin".into(),
            wan_url: "https://pocket.example.com".into(),
            wan_pin: "relaypin".into(),
            tailcat_url: "tcabc".into(),
            platform: "darwin".into(),
        }
    }

    #[test]
    fn line_id_roundtrips_through_its_wire_name() {
        for id in LineId::ALL {
            assert_eq!(
                LineId::parse(id.as_str()),
                Some(id),
                "线上名字必须能还原：{}",
                id.as_str()
            );
        }
        assert_eq!(
            LineId::parse("wan"),
            Some(LineId::Relay),
            "旧的 wan wire 名读成今天的中转（兼容老地址簿）"
        );
        assert_eq!(LineId::parse(""), None, "空串不是线路");
        assert_eq!(LineId::parse("offline"), None, "离线不是线路");
    }

    #[test]
    fn line_labels_are_the_three_agreed_names() {
        assert_eq!(LineId::Lan.label(), "内网");
        assert_eq!(LineId::Relay.label(), "中转");
        assert_eq!(LineId::Tailcat.label(), "Tailcat");
    }

    #[test]
    fn preference_tries_lan_then_tailcat_then_relay() {
        assert_eq!(
            LineId::PREFERENCE,
            [LineId::Lan, LineId::Tailcat, LineId::Relay],
            "内网最快，其次直连，最后才中转"
        );
    }

    #[test]
    fn lan_line_skips_with_a_reason_when_the_phone_has_no_wifi() {
        let st = TailcatState::default();
        let lines = lines_for(&server());
        let line = lines[0].as_ref();
        assert_eq!(line.id(), LineId::Lan);
        let probe = line.measure(&ctx(&st, false));
        assert!(!probe.ok, "没 Wi-Fi 时内网必须判不通");
        assert_eq!(probe.note, crate::generated::i18n::t("手机没连 Wi-Fi，内网连不上", &[]));
    }

    #[test]
    fn tailcat_line_is_skipped_without_an_address() {
        let mut s = server();
        s.tailcat_url = String::new();
        let st = TailcatState::default();
        let lines = lines_for(&s);
        let line = lines[1].as_ref();
        assert_eq!(line.id(), LineId::Tailcat);
        let probe = line.measure(&ctx(&st, true));
        assert!(!probe.ok);
        assert!(probe.note.contains("Tailcat"), "要说清是 Tailcat 没配置");
    }

    #[test]
    fn tailcat_line_reports_the_error_it_was_given() {
        let st = TailcatState {
            connected: false,
            local_port: 0,
            path: "idle".into(),
            error: "打洞失败".into(),
            address: "tc://a".into(),
        };
        let lines = lines_for(&server());
        let line = lines[1].as_ref();
        let probe = line.measure(&ctx(&st, true));
        assert!(!probe.ok);
        assert_eq!(probe.note, "打洞失败", "助手给的原因要原样带给用户");
    }

    #[test]
    fn connected_tailcat_exposes_a_loopback_entry() {
        let st = TailcatState {
            connected: true,
            local_port: 54321,
            path: "direct".into(),
            error: String::new(),
            address: "tc://a".into(),
        };
        let lines = lines_for(&server());
        let line = lines[1].as_ref();
        assert_eq!(
            line.entry(&ctx(&st, true)).as_deref(),
            Some("http://127.0.0.1:54321")
        );
        assert!(line.skip(&ctx(&st, true)).is_none(), "连上了就不该跳过");
    }

    #[test]
    fn tailcat_uses_the_relay_pin_because_the_proxy_sees_it_as_public() {
        let st = TailcatState::default();
        let lines = lines_for(&server());
        let line = lines[1].as_ref();
        assert_eq!(line.pin(&ctx(&st, true)), "relaypin");
    }

    #[test]
    fn lines_for_yields_all_three_in_preference_order() {
        let lines = lines_for(&server());
        let ids: Vec<LineId> = lines.iter().map(|l| l.id()).collect();
        assert_eq!(ids, LineId::PREFERENCE, "注册顺序必须等于选线优先级");
    }

    #[test]
    fn pick_channel_follows_preference_not_map_order() {
        let mut probes = LineProbes::new();
        probes.insert(
            LineId::Relay,
            LineProbe {
                ok: true,
                ms: 40,
                ..Default::default()
            },
        );
        probes.insert(
            LineId::Tailcat,
            LineProbe {
                ok: true,
                ms: 9,
                ..Default::default()
            },
        );
        assert_eq!(pick_channel(&probes), Some(LineId::Tailcat), "直连优于中转");
        probes.insert(
            LineId::Lan,
            LineProbe {
                ok: true,
                ms: 2,
                ..Default::default()
            },
        );
        assert_eq!(pick_channel(&probes), Some(LineId::Lan), "内网优于直连");
    }

    #[test]
    fn pick_channel_is_none_when_every_line_is_down() {
        let mut probes = LineProbes::new();
        probes.insert(LineId::Lan, LineProbe::default());
        assert_eq!(pick_channel(&probes), None);
    }
}
