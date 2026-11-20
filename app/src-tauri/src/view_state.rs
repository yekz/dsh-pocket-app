//! 全系统「当前视图状态」与导航决策的单一核心。
//!
//! 在它之前，「当前页在哪、该不该导航」这件事散在四处，各自用不同判据：
//!   - `page_on_relay`：host 白名单（127.0.0.1 / 127.0.0.2）
//!   - `mobile_page_on_server`：ip:port + origin
//!   - Kotlin `isOnMachine`：URL 前缀
//!   - `recover_active_view`：scheme + same_origin
//!
//! 判据不一致就出事：原生页 `http://tauri.localhost/` 也是 http，
//! `recover_active_view` 只判 scheme + same_origin，把它当成一张远程页，
//! 在后台断线恢复时跨源导航走，用户看到的是「在原生页看着看着自动变回网页，
//! 但顶栏按钮还显示网页（当前其实是 native）」。
//!
//! 这里把判据收口成纯函数：只吃 URL 字符串和上下文，不碰 AppHandle / 全局 / 时钟，
//! 可被单测穷举。业务函数只消费决策结果，不再各自反推页面类别。

use tauri::Url;

/// 全系统单一权威视图状态：导航身份 + 模式 + 页面类别的合成投影。
///
/// 这是「当前视图状态」的唯一 shape，Kotlin 三栏 / 前端 / adb 验证钩子都订阅它。
/// view_mode 的权威仍在 settings.json，不在这里存副本：每次由调用点从权威现取传入，
/// 避免多份镜像漂移（那正是「按钮显示 native、内容却是网页」的病根）。
/// page_kind 由 url 经 classify_page 推导，显式区分原生本地页与远程整页，不看 scheme。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ViewState {
    pub seq: u64,
    pub server_id: String,
    pub session_id: String,
    pub view_mode: String,
    /// as_label() 的标签：localApp / remote / other。
    pub page_kind: &'static str,
    pub url: String,
}

impl ViewState {
    /// 下发的统一 shape，所有订阅者共用一份字段口径。
    pub(crate) fn to_json(&self) -> serde_json::Value {
        serde_json::json!({
            "seq": self.seq,
            "serverId": self.server_id,
            "sessionId": self.session_id,
            "viewMode": self.view_mode,
            "pageKind": self.page_kind,
            "url": self.url,
        })
    }
}

/// 由导航身份 + 权威 view_mode + 当前 url 组装 ViewState —— 纯函数，可被单测穷举。
/// view_mode 由调用点从 settings 现取传入；page_kind 从 url 推导。
pub(crate) fn build_view_state(
    seq: u64,
    server_id: &str,
    session_id: &str,
    view_mode: &str,
    url: &str,
) -> ViewState {
    ViewState {
        seq,
        server_id: server_id.to_string(),
        session_id: session_id.to_string(),
        view_mode: view_mode.to_string(),
        page_kind: classify_page(Some(url), LOCAL_APP_HOST).as_label(),
        url: url.to_string(),
    }
}

/// 原生本地页的固定 host（APP_PAGE = http://tauri.localhost/）。
/// 判「是不是原生页」只认它，不再靠 scheme 猜——http 也可能是远程页。
pub(crate) const LOCAL_APP_HOST: &str = "tauri.localhost";

/// 当前 WebView 停在哪一类页面。这是「当前页在哪」的唯一分类。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum PageKind {
    /// 原生本地页 `http://tauri.localhost/`（原生聊天页 / 列表页）。
    /// 绝不能被后台断线恢复导航冲掉——那正是「自动变网页」的根因。
    LocalApp,
    /// 远程整页：任意 http/https，且 host 不是本地 app host。
    Remote,
    /// 非 http(s)（about:blank、tauri:// 等）或无法解析。
    Other,
}

impl PageKind {
    /// 下发给 Kotlin / 前端的显式类别标签。订阅者据此区分页面，
    /// 不再从 url 的 scheme 猜（http 也可能是远程页）。
    pub(crate) fn as_label(&self) -> &'static str {
        match self {
            PageKind::LocalApp => "localApp",
            PageKind::Remote => "remote",
            PageKind::Other => "other",
        }
    }
}

/// 页面类别 → 下发标签。纯函数，供 bridge 回包调用并可被单测穷举。
pub(crate) fn page_kind_label(url: Option<&str>, local_host: &str) -> &'static str {
    classify_page(url, local_host).as_label()
}

/// 只吃 URL 字符串，判定页面类别。纯函数。
pub(crate) fn classify_page(url: Option<&str>, local_host: &str) -> PageKind {
    let Some(raw) = url else {
        return PageKind::Other;
    };
    let Ok(parsed) = Url::parse(raw) else {
        return PageKind::Other;
    };
    match parsed.scheme() {
        "http" | "https" => {
            if parsed.host_str() == Some(local_host) {
                PageKind::LocalApp
            } else {
                PageKind::Remote
            }
        }
        _ => PageKind::Other,
    }
}

/// 当前页是不是停在本机回环口中继地址（host 白名单）。
///
/// `page_on_relay` 原先自己读 WebView URL 后拼 host 白名单判定；收口到这里，
/// 与 recover / connect_to 共用同一份「当前页在哪」的分类原语。
/// 先认页面类别必须是远程页（本地 app 页 http://tauri.localhost/ 直接排除），
/// 再看 host 是否落在两个回环槽位上。
pub(crate) fn is_relay_host_page(url: Option<&str>, local_host: &str, relay_a: &str, relay_b: &str) -> bool {
    if classify_page(url, local_host) != PageKind::Remote {
        return false;
    }
    let Some(raw) = url else {
        return false;
    };
    let Ok(parsed) = Url::parse(raw) else {
        return false;
    };
    matches!(parsed.host_str(), Some(h) if h == relay_a || h == relay_b)
}

/// 同源判定（scheme + host + port），与全仓 `same_origin` 同一口径。
pub(crate) fn same_origin(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme()
        && a.host_str() == b.host_str()
        && a.port_or_known_default() == b.port_or_known_default()
}

/// 后台断线恢复该不该重新导航。纯决策。
///
/// 返回 `Some(url)` 表示要导航到该地址；`None` 表示原地不动。
/// 规则（按优先级）：
/// 1. 当前页不是远程页（本地 app 页 / about:blank / 取不到地址）→ 不导航。
///    这一条修掉「原生页被后台恢复导航冲成网页」。
/// 2. 当前页与 target 同源 → 不导航（SSE/WebSocket 自己重连，不重载丢草稿）。
/// 3. 当前是远程页且跨源 → 导航到 target。
pub(crate) fn decide_recovery_navigation(
    current_url: Option<&str>,
    target_url: &str,
    local_host: &str,
) -> Option<String> {
    // 只有当前确实停在远程页才谈得上"恢复导航"。本地 app 页 / about:blank /
    // 取不到地址，一律不动——这条挡住"原生页被后台恢复冲成网页"。
    if classify_page(current_url, local_host) != PageKind::Remote {
        return None;
    }
    let (Ok(cur), Ok(target)) = (Url::parse(current_url.unwrap_or("")), Url::parse(target_url)) else {
        return None;
    };
    // 同源交给页面自己的 SSE/WebSocket 重连，不重载（保住草稿与滚动位置）。
    if same_origin(&cur, &target) {
        return None;
    }
    Some(target_url.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOCAL: &str = "tauri.localhost";

    #[test]
    fn classify_local_app_page() {
        assert_eq!(classify_page(Some("http://tauri.localhost/"), LOCAL), PageKind::LocalApp);
    }

    #[test]
    fn classify_remote_page() {
        assert_eq!(
            classify_page(Some("http://127.0.0.1:47821/?token=x"), LOCAL),
            PageKind::Remote
        );
        assert_eq!(
            classify_page(Some("https://slug.dsh-pocket.test:8443/"), LOCAL),
            PageKind::Remote
        );
    }

    #[test]
    fn classify_non_http_and_missing_as_other() {
        assert_eq!(classify_page(Some("about:blank"), LOCAL), PageKind::Other);
        assert_eq!(classify_page(Some("tauri://localhost"), LOCAL), PageKind::Other);
        assert_eq!(classify_page(None, LOCAL), PageKind::Other);
    }

    #[test]
    fn page_kind_label_distinguishes_local_app_from_remote() {
        // 两者都是 http：只有显式 host 判定能分开，scheme 猜不出来。
        assert_eq!(
            page_kind_label(Some("http://tauri.localhost/?pocket_view=chat"), LOCAL),
            "localApp"
        );
        assert_eq!(
            page_kind_label(Some("http://127.0.0.1:47821/?token=x"), LOCAL),
            "remote"
        );
        assert_eq!(page_kind_label(None, LOCAL), "other");
    }

    #[test]
    fn relay_page_accepts_both_loopback_hosts() {
        assert!(is_relay_host_page(
            Some("http://127.0.0.1:47821/?token=x"),
            LOCAL, "127.0.0.1", "127.0.0.2"
        ));
        assert!(is_relay_host_page(
            Some("http://127.0.0.2:47822/"),
            LOCAL, "127.0.0.1", "127.0.0.2"
        ));
    }

    #[test]
    fn relay_page_rejects_local_app_and_remote_host() {
        // 原生本地页 / 公网远程页都不是回环槽位，不能算「已停在 relay」。
        assert!(!is_relay_host_page(
            Some("http://tauri.localhost/"), LOCAL, "127.0.0.1", "127.0.0.2"
        ));
        assert!(!is_relay_host_page(
            Some("https://slug.dsh-pocket.test:8443/"), LOCAL, "127.0.0.1", "127.0.0.2"
        ));
        assert!(!is_relay_host_page(None, LOCAL, "127.0.0.1", "127.0.0.2"));
    }

    #[test]
    fn recovery_never_navigates_local_app_page() {
        // 根因 2：原生页也是 http，旧判据把它当远程页跨源导航 → 自动变网页。
        assert_eq!(
            decide_recovery_navigation(
                Some("http://tauri.localhost/"),
                "http://127.0.0.1:47821/?token=fresh",
                LOCAL,
            ),
            None,
            "原生本地页绝不能被后台恢复导航冲掉"
        );
    }

    #[test]
    fn recovery_never_navigates_same_origin_remote_page() {
        assert_eq!(
            decide_recovery_navigation(
                Some("http://127.0.0.1:47821/?token=old&dsh-pocket-pending=1"),
                "http://127.0.0.1:47821/?token=fresh",
                LOCAL,
            ),
            None,
            "同源只比 scheme/host/port，token 与 pending 差异不算跨源"
        );
    }

    #[test]
    fn recovery_navigates_cross_origin_remote_page() {
        let target = "https://slug.dsh-pocket.test:8443/?token=fresh";
        assert_eq!(
            decide_recovery_navigation(Some("http://127.0.0.1:47821/"), target, LOCAL),
            Some(target.to_string()),
            "远程页换 origin（回环 ↔ 公网）才值得整页重载救 401"
        );
    }

    #[test]
    fn recovery_never_navigates_without_current_url() {
        assert_eq!(
            decide_recovery_navigation(None, "http://127.0.0.1:47821/", LOCAL),
            None,
            "当前地址取不到时保守不动"
        );
    }

    // ── ViewState 单一投影：所有下发口共用同一份 shape ──

    #[test]
    fn view_state_projects_native_local_page_as_local_app() {
        // 根因 2 的投影层：原生落地页是 http，但必须被显式标成 localApp。
        let vs = build_view_state(7, "s-a", "sess-1", "native", "http://tauri.localhost/?pocket_view=chat");
        assert_eq!(vs.seq, 7);
        assert_eq!(vs.server_id, "s-a");
        assert_eq!(vs.session_id, "sess-1");
        assert_eq!(vs.view_mode, "native");
        assert_eq!(vs.page_kind, "localApp", "原生本地页即使 scheme 是 http 也要标 localApp");
        assert_eq!(vs.url, "http://tauri.localhost/?pocket_view=chat");
    }

    #[test]
    fn view_state_projects_relay_page_as_remote() {
        let vs = build_view_state(8, "s-b", "sess-2", "web", "http://127.0.0.1:47821/?token=x");
        assert_eq!(vs.view_mode, "web");
        assert_eq!(vs.page_kind, "remote");
    }

    #[test]
    fn view_state_to_json_carries_all_six_sources() {
        // 下发 shape 必须带齐六源，Kotlin 三栏才能订阅单一 onViewState。
        let vs = build_view_state(9, "s-c", "sess-3", "native", "http://tauri.localhost/");
        let j = vs.to_json();
        assert_eq!(j["seq"], 9);
        assert_eq!(j["serverId"], "s-c");
        assert_eq!(j["sessionId"], "sess-3");
        assert_eq!(j["viewMode"], "native");
        assert_eq!(j["pageKind"], "localApp");
        assert_eq!(j["url"], "http://tauri.localhost/");
    }
}
