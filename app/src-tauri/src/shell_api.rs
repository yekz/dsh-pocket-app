//! 壳与 Rust 的唯一方法出口与事件出口（S1）。
//!
//! 桌面 Tauri 与 Android JNI 都只走这里的两个函数：
//! `shell_dispatch(method, params)` 是统一入口，`shell_emit(kind, payload)` 是统一出口。
//! 方法表只登记名字；枚举、参数校验与业务真源仍留在 native_bridge。

use serde_json::{json, Value};
#[cfg(desktop)]
use tauri::Emitter;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};

/// 每类事件的单调序号。
///
/// gen（view_gen）只由导航身份决定，连续两帧 status / sessions 会共享同一个 gen。
/// Kotlin 的 NativeStateStore 过去按 gen 去重，第二帧被丢弃。现在事件 payload 同时
/// 带 gen（身份）和 eventSeq（该 kind 的帧序），消费方按两维判新旧。
/// 按 kind 分桶：一类事件的帧不会影响另一类的序号。
static EVENT_SEQS: LazyLock<Mutex<HashMap<String, AtomicU64>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// 领一个该 kind 的下一个序号。从 1 起，同一 kind 每调一次加一。
pub fn next_event_seq(kind: &str) -> u64 {
    let mut map = EVENT_SEQS.lock().unwrap_or_else(|e| e.into_inner());
    let counter = map.entry(kind.to_string()).or_insert_with(|| AtomicU64::new(0));
    counter.fetch_add(1, Ordering::Relaxed) + 1
}

/// 统一方法名。新增壳能力时先在这里登记，再在 native_bridge::Method 落地。
pub const SHELL_METHODS: &[&str] = &[
    "shell.bootstrap",
    "shell.status",
    "shell.sessions",
    "shell.archive",
    "shell.saveServer",
    "shell.deleteServer",
    "shell.openSession",
    "shell.newSession",
    "shell.openExternal",
    "shell.fetchFile",
    "shell.fetchDiff",
    "shell.checkUpdate",
    "shell.live",
    "shell.notifySet",
    "shell.notifySetKind",
    "shell.setLanCapable",
    "shell.tailcatStatus",
    "shell.viewMode",
    "shell.language",
    "shell.tailcatIdentity",
    "shell.tailcatTrace",
    "shell.lineRelayPort",
    "shell.relaySlots",
    "shell.residentTarget",
    "shell.logTz",
    "shell.navState",
    "shell.navAck",
    "shell.lineFailed",
    "shell.suppressWebNav",
    "shell.setPollingPaused",
    "shell.logLevel",
    "shell.logWrite",
];

/// 统一 kind → 桌面 Tauri 事件名。S1 只加新名，旧名留一版给前端分批迁移。
const DESKTOP_EVENT_ALIASES: &[(&str, &str)] = &[
    ("status", "pocket://status"),
    ("sessions", "pocket://sessions"),
    ("sessionsPatch", "pocket://sessionsPatch"),
    ("openProgress", "pocket://open-progress"),
    ("artifacts", "pocket://artifacts"),
    ("credits", "pocket://credits"),
    ("debug", "pocket://debug"),
    ("split", "pocket://split"),
    ("splitLayout", "pocket://split-layout"),
    ("overview", "pocket://overview"),
    ("overviewLayout", "pocket://overview-layout"),
    ("viewMode", "pocket://view-mode"),
    ("update", "pocket://update"),
    ("ready", "pocket://ready"),
    ("nav", "pocket://nav"),
    ("tailcatEnrolled", "pocket://tailcatEnrolled"),
    ("sessionsProgress", "pocket://sessionsProgress"),
    ("pocket://progress", "pocket://progress"),
];

/// 查统一 kind 对应的桌面事件名；仅原生 kind 没有别名，原样返回。
pub fn desktop_event_name(kind: &str) -> &str {
    DESKTOP_EVENT_ALIASES
        .iter()
        .find(|(unified, _)| *unified == kind)
        .map(|(_, alias)| *alias)
        .unwrap_or(kind)
}

/// 统一方法表查询。只认白名单方法名，未知名字返回 None。
pub fn has_method(method: &str) -> bool {
    SHELL_METHODS.contains(&method)
}

/// 壳形态：决定 WebView 里由谁画壳。
/// Desktop 是桌面壳 + WebView，AndroidNative 是安卓原生壳 + WebView。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShellForm {
    Desktop,
    AndroidNative,
}

/// 当前编译目标的壳形态。桌面 Tauri 构建为 Desktop，其余构建为 AndroidNative。
/// cargo test 在主机上不带 cfg(desktop)，这里与 Android 同归原生壳形态。
pub fn shell_form() -> ShellForm {
    #[cfg(desktop)]
    {
        ShellForm::Desktop
    }
    #[cfg(not(desktop))]
    {
        ShellForm::AndroidNative
    }
}

/// 是否向远程 WebView 注入桌面 facade 的 DOM 根节点（rail / footbar / 浮窗 / 抽屉）。
/// 桌面壳形态注入完整 facade；安卓原生壳形态只显示干净 DSH 网页，
/// 顶栏与抽屉由 Kotlin View 自绘，NATIVE_SHELL_CSS 仅作兜底。
pub fn shell_form_injects_desktop_facade(form: ShellForm) -> bool {
    form == ShellForm::Desktop
}

/// 按配置 profile 校验方法能力。未知 profile 或不在白名单内的方法一律拒绝。
/// dispatch 的调用方在需要能力门控时先过这里；不改变既有 shell_dispatch 的兼容行为。
pub fn method_allowed(profile: &str, method: &str) -> bool {
    crate::shell_config::capability::for_profile(profile).contains(&method)
}

/// 给回包套 gen/identity 信封。任何回包都过这里，桌面与 Android 同形。
/// 信封值取自 native_bridge 的独立原子快照，不拿 shared 锁。
fn wrap_envelope(out: String) -> String {
    crate::native_bridge::wrap_bridge_envelope(out)
}

/// 统一入口：方法名 + JSON 参数 → JSON 字符串。
/// 未知方法返回 `{"error": ...}` 信封，不 panic。
pub fn shell_dispatch(method: &str, params: &str) -> String {
    let started = std::time::Instant::now();
    crate::native_log::log(format!("→ {method} {}", crate::native_bridge::clip_params(params, 120)));
    let out = if has_method(method) {
        wrap_envelope(crate::native_bridge::dispatch_inner(method, params))
    } else {
        wrap_envelope(json!({ "error": format!("unknown method: {method}") }).to_string())
    };
    crate::native_log::log(format!(
        "← {method} {}ms {}",
        started.elapsed().as_millis(),
        crate::native_bridge::clip_params(&out, 160)
    ));
    out
}

/// 统一出口：按注册的传输适配器扇出。
/// 桌面发 Tauri `pocket://` 事件；Android 交给 native_bridge 的 JNI sink。
/// 每个事件 payload 都带 gen/identity 信封。
pub fn shell_emit(kind: &str, payload: &Value) {
    let gen = crate::native_bridge::bridge_gen();
    let identity = crate::native_bridge::bridge_identity();
    let event_seq = next_event_seq(kind);
    let mut enriched = payload.clone();
    if let Some(obj) = enriched.as_object_mut() {
        obj.insert("gen".into(), json!(gen));
        obj.insert("identity".into(), identity);
        obj.insert("eventSeq".into(), json!(event_seq));
    }
    #[cfg(desktop)]
    {
        if let Some(app) = crate::native_bridge::installed_app() {
            let _ = app.emit(desktop_event_name(kind), enriched.clone());
        }
    }
    #[cfg(not(desktop))]
    {
        let _ = (kind, &enriched);
    }
    crate::native_bridge::push_android_sink(kind, &enriched);
}

#[cfg(test)]
pub fn bridge_gen_for_test() -> u64 {
    crate::native_bridge::bridge_gen()
}

#[cfg(test)]
pub fn enrich_payload_for_test(kind: &str, payload: &mut Value) {
    let gen = crate::native_bridge::bridge_gen();
    let identity = crate::native_bridge::bridge_identity();
    let event_seq = next_event_seq(kind);
    if let Some(obj) = payload.as_object_mut() {
        obj.insert("gen".into(), json!(gen));
        obj.insert("identity".into(), identity);
        obj.insert("eventSeq".into(), json!(event_seq));
    }
}
