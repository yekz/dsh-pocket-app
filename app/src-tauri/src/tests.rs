use super::*;
use crate::shell_api::{shell_form_injects_desktop_facade, ShellForm};

/// 取从 marker 开始的函数体切片（到顶层右花括号前）。
/// Windows 下源码是 CRLF，裸 `\n}\n` 找不到顶层闭合，必须按行首 `}` 定位。
fn top_level_body<'a>(src: &'a str, marker: &str, label: &str) -> &'a str {
    let start = src.find(marker).unwrap_or_else(|| panic!("找不到 {label}"));
    let tail = &src[start..];
    let end = tail.find("\n}").unwrap_or_else(|| panic!("{label} 必须闭合"));
    &tail[..end]
}

fn notice(kind: &str) -> IncomingNotice {
    IncomingNotice {
        seq: 1,
        kind: kind.to_string(),
        title: "t".to_string(),
        body: "b".to_string(),
        session_id: "s1".to_string(),
    }
}

#[test]
fn notice_allowed_respects_master_switch_and_kind() {
    let mut prefs = NotifyPrefs::default();
    assert!(notice_allowed(&prefs, &notice("done")), "缺省全开时任务完成要弹");
    prefs.enabled = false;
    assert!(!notice_allowed(&prefs, &notice("done")), "总开关关掉后一类都不弹");
    prefs.enabled = true;
    prefs.kinds.insert("done".to_string(), false);
    assert!(!notice_allowed(&prefs, &notice("done")), "该类关掉后只关这一类");
    assert!(notice_allowed(&prefs, &notice("error")), "关掉 done 不影响 error");
    assert!(!notice_allowed(&prefs, &notice("future-kind")), "未知类型不弹");
}

#[test]
fn notice_click_maps_notification_id_to_session() {
    let mut sessions = std::collections::HashMap::new();
    sessions.insert(42, "sess-42".to_string());
    let click = notice_click_of(Some(42), &sessions).expect("已登记的通知要能查回 sessionId");
    assert_eq!(click.seq, 42);
    assert_eq!(click.session_id, "sess-42");
    assert!(notice_click_of(Some(7), &sessions).is_none(), "没登记的通知不打开会话");
    assert!(notice_click_of(None, &sessions).is_none(), "没有 id 的通知不打开会话");
}

#[test]
fn parse_notice_frame_reads_camel_case_session_id() {
    let frame = r#"{"seq":7,"kind":"done","title":"完成","body":"好了","sessionId":"s-7"}"#;
    let item = parse_notice_frame(frame).expect("合法通知帧要能解析");
    assert_eq!(item.seq, 7);
    assert_eq!(item.session_id, "s-7");
    assert_eq!(item.kind, "done");
}

#[test]
fn parse_notice_frame_rejects_non_notice_frames() {
    assert!(parse_notice_frame("not json").is_none(), "非 JSON 帧忽略");
    assert!(parse_notice_frame("[]").is_none(), "非对象帧忽略");
    assert!(parse_notice_frame(r#"{"seq":1}"#).is_none(), "缺字段的帧忽略");
}

/// 通知端点与插件 lib/notify.mjs 的 NOTIFY_PATH 同值。
/// 插件仓不能 include，这里把契约钉在本仓常量上，漂移由两仓集成时发现。
#[test]
fn notice_path_matches_plugin_contract() {
    assert_eq!(
        NOTIFY_PATH,
        "/__dsh-pocket/notify",
        "App 订阅的通知端点必须与插件 NOTIFY_PATH 一致"
    );
}

// build.rs 与测试共用同一份地址解析，避免 CI 与本机两套口径。
#[cfg(test)]
#[path = "../build_env.rs"]
mod build_env;

/// 决策在 inject_bar 里；所有调用点（含 on_page_load）共用这一个早退。
const SHELL_FORM_GATE: &str = "if !shell_api::shell_form_injects_desktop_facade(shell_api::shell_form())";

/// 顶栏让位规则抽成独立常量后，CSS 组装点才能按壳形态决定是否拼接。
const HEADER_YIELD_CONST: &str = "const REMOTE_HEADER_YIELD_CSS: &str";
/// 让位规则的特征片段，一条就足以判定这段 CSS 是否进入注入结果。
const HEADER_YIELD_MARKER: &str = "body{padding-top:var(--pocket-top-h) !important}";
/// CSS 组装表达式：壳形态在这里决定拼不拼 REMOTE_HEADER_YIELD_CSS。
const CSS_ASSEMBLY_MARKER: &str = r"{BAR_CSS}\n{REMOTE_FACADE_CSS}";

/// 从 lib.rs 读出壳形态判定与 CSS 组装表达式，供桌面/安卓两个用例各自断言。
fn css_assembly_expr(lib: &str) -> &str {
    let gate = lib
        .find("let header_yield_css =")
        .expect("CSS 组装点必须按壳形态决定是否拼接让位规则");
    let fmt = lib
        .find(CSS_ASSEMBLY_MARKER)
        .expect("CSS 组装点必须引用 REMOTE_FACADE_CSS");
    let line_end = lib[fmt..]
        .find('"')
        .map(|i| fmt + i)
        .unwrap_or(lib.len());
    &lib[gate..line_end]
}

/// 桌面壳保留注入的顶栏标题行，所以 DSH 网页顶栏必须继续让位。
#[test]
fn desktop_css_includes_header_yield_rules() {
    let lib = include_str!("lib.rs");
    assert!(
        lib.contains(HEADER_YIELD_CONST),
        "顶栏让位规则必须抽成独立常量，才能按壳形态门控"
    );
    let expr = css_assembly_expr(lib);
    assert!(
        expr.contains("shell_form_injects_desktop_facade")
            && expr.contains("REMOTE_HEADER_YIELD_CSS")
            && expr.contains("{header_yield_css}"),
        "桌面壳形态的 CSS 组装必须经壳形态判定拼接 REMOTE_HEADER_YIELD_CSS，当前为: {expr}"
    );
    assert!(
        lib.contains(HEADER_YIELD_MARKER),
        "让位规则必须仍在源码中，桌面端 DSH 网页顶栏需要它"
    );
}

/// 安卓壳形态不注入顶栏标题行，网页顶栏必须完整显示，不能收到让位规则。
#[test]
fn android_css_excludes_header_yield_rules() {
    let lib = include_str!("lib.rs");
    let expr = css_assembly_expr(lib);
    assert!(
        expr.contains("if shell_api::shell_form_injects_desktop_facade")
            && expr.contains("REMOTE_HEADER_YIELD_CSS")
            && expr.contains("} else {")
            && expr.contains("\"\"")
            && expr.contains("{header_yield_css}")
            && !expr.contains(HEADER_YIELD_MARKER),
        "安卓壳形态必须让 header_yield_css 取空串，CSS 组装不能带让位规则，当前为: {expr}"
    );
}

/// 桌面 WebView 由桌面壳承载，壳形态必须选桌面，才能注入完整 facade。
/// cargo test 在主机上不带 cfg(desktop)，这里用显式的 Desktop 入参钉住桌面分支。
#[test]
fn desktop_shell_form_injects_desktop_facade() {
    assert_eq!(
        shell_form_injects_desktop_facade(ShellForm::Desktop),
        true,
        "桌面壳形态必须让远程 WebView 注入桌面 facade"
    );
    let lib = include_str!("lib.rs");
    assert!(
        lib.contains(SHELL_FORM_GATE),
        "inject_bar 必须按壳形态决定是否注入桌面 facade"
    );
    assert!(
        lib.contains("const INJECT_JS: &str"),
        "桌面 facade 的注入脚本必须保留"
    );
}

/// Android 网页模式的 WebView 只承载 DSH 网页，原生壳自己画顶栏/抽屉/底栏。
/// 注入层必须从源头不注入桌面 facade 的 DOM 根节点。
#[test]
fn android_shell_form_skips_desktop_facade_roots() {
    assert_eq!(
        shell_form_injects_desktop_facade(ShellForm::AndroidNative),
        false,
        "安卓原生壳形态必须跳过桌面 facade 注入"
    );
    let lib = include_str!("lib.rs");
    for root in [
        "__pocket_bar",
        "__pocket_footbar",
        "__pocket_live_panel",
        "__pocket_rail",
        "__pocket_top",
        "__pocket_drawer",
    ] {
        assert!(
            lib.contains(root),
            "桌面 facade 根节点 {root} 必须在注入脚本里有定义，才能真正被跳过"
        );
    }
    let on_page_load = lib
        .find("on_page_load(")
        .expect("lib.rs 必须注册 on_page_load 回调");
    let gate = lib
        .find(SHELL_FORM_GATE)
        .expect("注入层必须有壳形态决策点");
    let inject_fn = lib
        .find("fn inject_bar(")
        .expect("lib.rs 必须定义 inject_bar");
    let inject_call = lib
        .find("inject_bar(&app, &shared, webview)")
        .expect("on_page_load 必须保留 inject_bar 调用点");
    assert!(
        gate > inject_fn && inject_call > on_page_load,
        "壳形态决策必须做在 inject_bar 内，所有调用点（含 on_page_load）共用"
    );
}

/// 桌面本地壳的底栏胶囊 / 浮窗要和安卓走同一份数据：Rust 暴露 live_counts 命令。
/// 桌面抽屉默认展开：本地 adapter 的 getInitialOpen 必须为 true，且 mount 时移除 hidden。
#[test]
fn desktop_drawer_defaults_open() {
    let main = include_str!("../../src/main.js");
    assert!(
        main.contains("getInitialOpen: () => behavior('leftDrawer').initialOpen !== false"),
        "冷启动抽屉开合必须由配置决定"
    );
    let drawer = include_str!("../../src/drawer/drawer.js");
    assert!(
        drawer.contains("drawerRoot.removeAttribute('hidden')"),
        "初始展开时必须移除 hidden 属性，否则浏览器原生 [hidden] 让它不可见"
    );
}

/// 抽屉开合改内容区宽度：report_stage_bounds 必须重排 webview，不能只存值。
#[test]
fn stage_bounds_report_repositions_webviews() {
    let src = include_str!("lib.rs");
    assert!(
        src.contains("fn report_stage_bounds(app: AppHandle"),
        "上报矩形要带 AppHandle 才能重定位 webview"
    );
    assert!(
        src.contains("view.set_size(LogicalSize::new(sw, sh))"),
        "上报后必须重设 webview 尺寸，否则内容区不随抽屉变宽"
    );
}

/// 本地设置页与主题色弹窗都在本地页：进入时会话区子 WebView 必须让位。
#[test]
fn local_shell_context_hides_remote_webviews() {
    let src = include_str!("lib.rs");
    assert!(
        src.contains("fn set_shell_context("),
        "要有统一命令接收本地视图与弹窗状态"
    );
    assert!(
        src.contains("set_shell_context,"),
        "set_shell_context 必须注册进 generate_handler"
    );
    assert!(
        src.contains("fn shell_context_blocks("),
        "要有一个判据决定会话区是否让位"
    );
    let main = include_str!("../../src/main.js");
    assert!(
        main.contains("function syncShellContext()"),
        "本地页要集中sync一次视图与弹窗状态"
    );
    assert!(
        main.contains("invoke('set_shell_context'"),
        "showView 与弹窗必须通知 Rust 隐藏或恢复会话区"
    );
}

/// 自动续会话等异步路径新建的 WebView 也不能盖住正在显示的本地设置页。
#[test]
fn new_webview_respects_shell_context() {
    let src = include_str!("lib.rs");
    assert!(
        src.contains("if shell_context_blocks(&shared)"),
        "新建与激活 WebView 前必须检查本地壳状态"
    );
}

#[test]
fn desktop_live_counts_command_is_registered() {
    let src = include_str!("lib.rs");
    assert!(
        src.contains("fn live_counts("),
        "要有 live_counts 命令给本地壳取胶囊数据"
    );
    assert!(
        src.contains("live_counts,"),
        "live_counts 必须注册进 generate_handler"
    );
}

/// 桌面底栏的左右键经 Rust 桥接远程 webview：命令必须存在且按 active 找 webview。
#[test]
fn remote_sidebar_toggle_command_uses_active_webview() {
    assert!(
        REMOTE_FACADE_JS.contains("__pocketToggleSidebar"),
        "远程页要暴露左侧栏钩子"
    );
    assert!(
        INJECT_JS.contains("__pocket_menu") && INJECT_JS.contains("__pocket_right"),
        "远程注入要建左右侧栏按钮"
    );
}

/// 桌面新架构：远程页不再 mount 自己的壳，只留侧栏 hack 钩子。
#[test]
fn remote_facade_skips_shell_on_desktop() {
    assert!(
        REMOTE_FACADE_JS.contains("DESKTOP_SHELL"),
        "远程 facade 要识别桌面新架构"
    );
    assert!(
        REMOTE_FACADE_JS.contains("window.__pocketToggleSidebar")
            && REMOTE_FACADE_JS.contains("window.__pocketToggleRightbar"),
        "桌面远程页只暴露侧栏 hack 钩子给本地底栏"
    );
}

/// 诊断用：把完整注入脚本写到 /tmp，便于在浏览器里复现远程页的 DOM 与事件。
/// 只在 DUMP_INJECT_JS=1 时生效，正常测试不写盘。
#[test]
fn dump_inject_js_for_browser_repro() {
    if std::env::var("DUMP_INJECT_JS").ok().as_deref() != Some("1") { return; }
    let servers: Vec<Server> = vec![];
    let status = HashMap::new();
    let script = control_bar(&servers, "s1", "lan", &status, "http://127.0.0.1:3081",
        &serde_json::json!({"at":0,"servers":[]}), &serde_json::json!(null), "4.0.3", "", "");
    let _ = std::fs::write("/tmp/dsh-inject.js", script);
}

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
    let s: Settings = serde_json::from_str(r#"{}"#).unwrap();
    assert_eq!(s.view_mode, "web", "老配置没有 viewMode 时要回落 web");
    let s2: Settings = serde_json::from_str(r#"{"viewMode":"native"}"#).unwrap();
    assert_eq!(s2.view_mode, "native");
}

// ---------- 跨仓偏好迁移：字段归一 + 老配置缺省（P1-7 / P1-8，先红后绿） ----------

/// 老 settings.json 没有 themeColor / notifyPrefs，必须给稳定缺省。
#[test]
fn settings_deserialize_defaults_theme_and_notify() {
    let s: Settings = serde_json::from_str(r#"{}"#).unwrap();
    assert_eq!(s.theme_color, "", "缺 themeColor 时回未设置，让各端保留默认色");
    assert_eq!(s.notify_prefs.enabled, true, "缺 notifyPrefs 时按 NotifyPrefs 旧缺省开");
    assert_eq!(s.notify_prefs.kinds.len(), 5, "缺 notifyPrefs 时五类通知全开");
    assert!(
        s.notify_prefs.kinds.iter().all(|(_, on)| *on),
        "缺 notifyPrefs 时五类通知缺省都为 true"
    );
}

/// 字段归一：大小写、短色值、未知 kind、重复 kind 都收敛到单一口径。
#[test]
fn settings_normalize_theme_and_notify_fields() {
    assert_eq!(normalize_theme_color(" #abc "), "#AABBCC", "短色值扩成 #RRGGBB 大写");
    assert_eq!(normalize_theme_color("xyz"), "", "非 hex 色值回未设置");
    let raw = serde_json::json!({
        "themeColor": "#d97757",
        "viewMode": "NATIVE",
        "notifyPrefs": {
            "enabled": true,
            "kinds": {"ask": true, "plan": false, "bogus": true, "done": false}
        }
    });
    let mut s: Settings = serde_json::from_value(raw).unwrap();
    s.normalize();
    assert_eq!(s.theme_color, "#D97757", "主题色归一为大写 #RRGGBB");
    assert_eq!(s.view_mode, "web", "非法 viewMode 归一为 web");
    assert_eq!(s.notify_prefs.kinds.len(), 5, "未知 kind 剔除后补齐五类缺省");
    assert_eq!(s.notify_prefs.kinds["ask"], true, "显式 true 保留");
    assert_eq!(s.notify_prefs.kinds["plan"], false, "显式 false 保留");
    assert_eq!(s.notify_prefs.kinds["done"], false, "显式 false 不被缺省覆盖");
    assert_eq!(s.notify_prefs.kinds["approval"], true, "缺项按 true 补齐");
}

/// 版本门控：未写 schemaVersion 的老配置要按 v0 处理，缺省值照旧。
#[test]
fn settings_schema_version_defaults_to_v0() {
    let s: Settings = serde_json::from_str(r#"{"viewMode":"native"}"#).unwrap();
    assert_eq!(s.schema_version, 0, "老配置没有版本字段按 0 处理");
}

/// 写盘结果由纯函数决定，失败不假报成功；写盘用临时文件再 rename。
#[test]
fn settings_write_helper_uses_temp_then_rename_and_reports_failure() {
    let src = include_str!("lib.rs");
    let body = top_level_body(src, "fn write_settings_at(", "写盘函数");
    assert!(body.contains("set_extension"), "临时文件不能覆盖正式文件名");
    assert!(body.contains("std::fs::rename"), "写入必须 rename 原子替换");
    assert!(body.contains("set_permissions"), "临时文件落盘前必须收紧权限");

    let root = std::env::temp_dir().join(format!("dsh-settings-test-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&root);
    let target = root.join("settings.json");
    let _ = std::fs::remove_file(&target);
    let s = Settings::default();
    write_settings_at(&target, &s).expect("首次写入应成功");
    let first = std::fs::read_to_string(&target).expect("目标文件可读");
    let parsed: Settings = serde_json::from_str(&first).unwrap();
    assert_eq!(parsed.view_mode, "web", "第一次写入的 JSON 必须能读回");
    assert_eq!(parsed.theme_color, "", "空主题色也要落盘，供跨端双读");
    assert_eq!(parsed.notify_prefs.kinds.len(), 5, "通知偏好五类必须落盘");
    let _ = std::fs::remove_dir_all(&root);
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
        "https://wan.example.com:8443",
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

// 手机端统一回环口：页面地址永远是 http://<回环 IP>:<中继端口>，
// 换线只换中继的转发目标。这组用例盯的就是「换线后页面地址必须没变」。
#[test]
fn relay_entry_keeps_the_page_on_the_loopback_port() {
    let url = relay_entry(41234, &server(), "lan").expect("内网配了地址就该有回环入口");
    assert!(url.starts_with(&format!("http://{}:41234/", RELAY_IP_A)), "页面必须停在回环口，实际 {url}");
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
fn relay_slots_use_distinct_loopback_ips() {
    // A/B 两台常驻电脑各占一个回环 IP。cookie 按 host 存、不按端口存（RFC 6265），
    // 两个 host 必须不同，否则一台的 token 会发给另一台。
    assert_eq!(RELAY_IP_A, "127.0.0.2", "A 槽（单机默认）要判为远程，避开设计台本地预览端口");
    assert_eq!(RELAY_IP_B, "127.0.0.3", "B 槽必须与 A 不同 host，保住双机 cookie 隔离");
    assert_ne!(RELAY_IP_A, RELAY_IP_B, "两槽 host 不能相同");
    // 端口到 IP 的映射：Kotlin 只报端口，Rust 按端口推 IP。
    assert_eq!(relay_ip_for_port(RELAY_PORT_A), RELAY_IP_A);
    assert_eq!(relay_ip_for_port(RELAY_PORT_B), RELAY_IP_B);
    assert_eq!(relay_ip_for_port(0), RELAY_IP_A, "非 B 槽端口一律落 A");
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

/// 网页模式没有我们自己的底栏：必须保留 DSH 页面左上角的侧栏开关，
/// 否则用户打不开左侧菜单。不要再恢复隐藏 leadingSeat 的 hack。
#[test]
fn leading_seat_toggle_stays_visible_without_app_bar() {
    let rule = r#":not([data-pocket-desktop]) [data-mobile-nav="frame"] > [class*="_leadingSeat"]"#;
    assert!(
        !BAR_CSS.contains(rule),
        "网页模式没有 App 底栏，必须保留 DSH 自带侧栏入口"
    );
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
        INJECT_JS.contains("__pocketT('任务 0·{id}', { id: String(data.sessionId || sid || '').slice(-6) })"),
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

/// 端点路径在本仓内单源：Rust 的 LIVE_PATH 是权威，注入脚本必须用它同值。
/// 拆仓后不再读插件源码；插件侧的端点常量由插件仓自己的守卫维护。
#[test]
fn live_path_matches_injected_script() {
    assert_eq!(LIVE_PATH, "/__dsh-pocket/live", "端点常量不能被改掉");
    assert!(
        INJECT_JS.contains("/__dsh-pocket/live"),
        "注入脚本必须拉插件那条端点"
    );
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
fn archive_url_carries_pin_and_path() {
    // 原生模式归档走插件端点；路径与 lib/archive.mjs 的 ARCHIVE_PATH 同源，守卫盯着。
    assert_eq!(
        archive_url("http://192.168.1.5:3081/", "ab 12"),
        "http://192.168.1.5:3081/__dsh-pocket/archive?token=ab%2012"
    );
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
    let ok = artifact_entry_json(&s1, None, Some(&snap), "sess-1");
    let err = artifact_entry_json(&s2, Some("旧插件".into()), None, "sess-1");
    assert_eq!(ok["artifacts"][0]["name"], "a.txt");
    assert_eq!(ok.get("error"), None);
    assert_eq!(err["artifacts"].as_array().unwrap().len(), 0);
    assert_eq!(err["error"], "旧插件");
}

/// 切会话后插件冷构建可能超过壳侧超时；取数失败时不能拿上一会话的产物
/// 冒充当前会话，否则右栏停在旧项目 / 旧文件列表（铁律 16）。
#[test]
fn cached_artifacts_rejects_a_different_session() {
    let prev = serde_json::json!({
        "servers": [{
            "id": "s1",
            "sessionId": "sess-old",
            "artifacts": [{ "name": "old.md" }],
        }],
    });
    assert!(cached_artifacts(&prev, "s1", "sess-old").is_some());
    assert!(cached_artifacts(&prev, "s1", "sess-new").is_none());
}

/// 产物行必须带会话 id：签名比对与右栏重画都靠它区分会话。
#[test]
fn artifact_entry_carries_session_id() {
    let s1 = Server { id: "s1".into(), ..server() };
    let entry = artifact_entry_json(&s1, None, None, "sess-7");
    assert_eq!(entry["sessionId"], "sess-7");
}

// ---------- 积分：按机器聚合、签名忽略时间戳、URL 拼法 ----------

/// 签名必须忽略顶层 at 与每台机器快照里的 at：插件每轮都换 at，
/// 不去掉就会每轮都判成「有变化」，右栏被无意义重画。
#[test]
fn credits_signature_ignores_timestamps() {
    let a = serde_json::json!({
        "at": 1,
        "servers": [{ "id": "s1", "snapshot": { "at": 100, "status": "ready", "totals": { "credits": 10 } } }]
    });
    let b = serde_json::json!({
        "at": 999999,
        "servers": [{ "id": "s1", "snapshot": { "at": 888, "status": "ready", "totals": { "credits": 10 } } }]
    });
    assert_eq!(credits_signature(&a), credits_signature(&b));
    let c = serde_json::json!({
        "at": 999999,
        "servers": [{ "id": "s1", "snapshot": { "at": 888, "status": "ready", "totals": { "credits": 20 } } }]
    });
    assert_ne!(credits_signature(&a), credits_signature(&c), "积分数字变了必须算变化");
}

/// 首轮 loading 帧只唤醒骨架：servers 为空，Kotlin 不能把它当成机器数据。
#[test]
fn loading_frame_carries_only_loading_state() {
    let frame = loading_frame(1234);
    assert_eq!(frame["loading"], true);
    assert_eq!(frame["at"], serde_json::json!(1234));
    assert_eq!(frame["servers"].as_array().unwrap().len(), 0);
}

/// 一次性闸门：每轮兜底都发 loading，右栏就会每 60 秒闪一次骨架。
#[test]
fn initial_loading_frame_is_emitted_once() {
    let mut sent = false;
    assert!(take_initial_loading(&mut sent));
    assert!(!take_initial_loading(&mut sent));
    assert!(!take_initial_loading(&mut sent));
}

/// loading 是帧状态，不是内容：签名忽略它，真实快照才不会被当成变化再推一次。
#[test]
fn credits_signature_ignores_loading_flag() {
    let a = serde_json::json!({ "loading": true, "servers": [] });
    let b = serde_json::json!({ "loading": false, "servers": [] });
    assert_eq!(credits_signature(&a), credits_signature(&b));
}

#[test]
fn artifacts_signature_ignores_loading_flag() {
    let a = serde_json::json!({ "loading": true, "servers": [] });
    let b = serde_json::json!({ "loading": false, "servers": [] });
    assert_eq!(artifacts_signature(&a), artifacts_signature(&b));
}

/// 坏缓存当没有：截断 JSON、空数组、只有错误行的文件都不能拿去画冷启动首帧。
#[test]
fn credits_cache_rejects_broken_or_empty_payload() {
    assert!(parse_credits_cache("{").is_none());
    assert!(parse_credits_cache("{}").is_none());
    assert!(parse_credits_cache(r#"{"at":1,"servers":[]}"#).is_none());
    let bad = r#"{"at":1,"servers":[{"id":"s1","error":"旧插件","snapshot":null}]}"#;
    assert!(parse_credits_cache(bad).is_none());
    let good = r#"{"at":1,"servers":[{"id":"s1","snapshot":{"totals":{}}}]}"#;
    let parsed = parse_credits_cache(good).expect("有真实快照的缓存必须认");
    assert_eq!(parsed["loading"], false);
}

/// 只落成功取到的快照。错误行写进缓存会把一次失败钉在下一次冷启动。
#[test]
fn credits_cache_write_needs_a_real_snapshot() {
    let err = serde_json::json!({"at":1,"servers":[{"id":"s1","error":"旧插件","snapshot":null}]});
    assert!(!credits_cache_worth_saving(&err));
    let ok = serde_json::json!({"at":1,"servers":[{"id":"s1","snapshot":{"totals":{"credits":10}}}]});
    assert!(credits_cache_worth_saving(&ok));
}

/// 切网只唤醒会话聚合，会让积分和产物继续等 60/30 秒兜底。
#[test]
fn lan_capable_change_wakes_all_three_syncs() {
    let src = include_str!("native_bridge.rs");
    let start = src.find("Method::SetLanCapable =>").expect("必须找到 setLanCapable 分支");
    let end = src.find("Method::SetPollingPaused =>").unwrap_or(src.len());
    let branch = &src[start..end];
    assert!(branch.contains("st.sessions_bus.bump_gen()"), "会话仍要立刻重算");
    assert!(branch.contains("st.artifacts_bus.bump_gen()"), "产物不能等 30 秒兜底");
    assert!(branch.contains("st.credits_bus.bump_gen()"), "积分不能等 60 秒兜底");
}

/// 一台有快照、一台取数失败：错误行只带 error、snapshot 为 null，
/// 不能把错误写成 0 或空快照，否则 Kotlin 会把「插件没升级」画成「没有积分」。
#[test]
fn credit_entry_keeps_error_and_snapshot_separate() {
    let s1 = Server { id: "s1".into(), name: "电脑一".into(), platform: "darwin".into(), ..server() };
    let s2 = Server { id: "s2".into(), name: "电脑二".into(), ..server() };
    let snap = serde_json::json!({ "at": 1, "status": "ready", "totals": { "credits": 100 } });
    let ok = credits_entry_json(&s1, None, Some(&snap));
    let err = credits_entry_json(&s2, Some("旧插件".into()), None);
    assert_eq!(ok["id"], "s1");
    assert_eq!(ok["name"], "电脑一");
    assert_eq!(ok["platform"], "darwin");
    assert_eq!(ok["snapshot"], snap);
    assert_eq!(ok.get("error"), None);
    assert_eq!(err["snapshot"], serde_json::Value::Null, "错误行必须显式给 null");
    assert_eq!(err["error"], "旧插件");
    assert_eq!(err.get("platform"), None, "没学到系统就别写 platform");
}

/// 旧快照回填只认「有快照且没 error」的行：上一轮就是错误还拿来兜底，
/// 只会把错误永久钉在右栏上。
#[test]
fn cached_credits_ignores_error_rows() {
    let prev = serde_json::json!({ "servers": [
        { "id": "s1", "snapshot": { "at": 1, "status": "ready" } },
        { "id": "s2", "error": "密码错误", "snapshot": null },
        { "id": "s3", "snapshot": null }
    ]});
    assert!(cached_credits(&prev, "s1").is_some());
    assert!(cached_credits(&prev, "s2").is_none());
    assert!(cached_credits(&prev, "s3").is_none());
    assert!(cached_credits(&prev, "missing").is_none());
}

/// 地址拼法：去尾斜杠、拼端点、PIN 走 urlencode（空格与 & 必须转义）。
#[test]
fn credits_url_joins_base_path_and_pin() {
    assert_eq!(
        credits_url("http://192.168.1.5:3081/", "ab c&d"),
        "http://192.168.1.5:3081/__dsh-pocket/credits?token=ab%20c%26d"
    );
    assert_eq!(
        credits_url("https://example.com", "11112222"),
        "https://example.com/__dsh-pocket/credits?token=11112222"
    );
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
    // 必须同时设 lan_capable_at=now（刚判定没 Wi-Fi、TTL 未过期）：
    // 只设 false 而不设时间戳，lan_capable_now 会当成「判断已过期」重新选内网。
    {
        let mut st = shared.lock().unwrap();
        st.lan_capable = false;
        st.lan_capable_at = Some(Instant::now());
    }
    let wan = sessions_targets(&shared);
    assert_eq!(wan[0].1, "https://fixed.example.com");

    // 密码冷却期内的机器先不建连，免得把代理限速锁续期。
    shared.lock().unwrap().session_auth_hold
        .insert("s1".into(), Instant::now() + Duration::from_secs(120));
    assert!(sessions_targets(&shared).is_empty());
}

/// 回 Wi-Fi 后，SSE 订阅目标必须重新选内网（审计 R2）。
/// 看门狗探通只清 lan_fail_streak、不把 lan_capable 置回 true；
/// 若取数路径读原始标志，回 Wi-Fi 后会永远只订公网。
#[test]
fn sessions_targets_reconsiders_lan_after_capability_ttl() {
    let shared = Shared::default();
    {
        let mut st = shared.lock().unwrap();
        st.lan_capable = false;
        st.lan_capable_at = Some(Instant::now() - CAPABILITY_TTL - Duration::from_secs(1));
        st.lan_fail_streak = 0;
        st.servers.push(server());
        st.status.insert("s1".into(), status(true, true));
    }
    let targets = sessions_targets(&shared);
    assert_eq!(targets.len(), 1, "一台机器仍只开一条长连接");
    assert_eq!(
        targets[0].1, "http://192.168.1.5:3081",
        "lan_capable 判断过期后应重新选内网，不能只认原始 false 标志"
    );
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
        SHARED_DRAWER_JS.contains("data-dsh-drawer-action=\"settings\""),
        "共享抽屉真源要有「设置」入口（远程页 mount 同一份）"
    );
    assert!(
        !SHARED_DRAWER_JS.contains("data-dsh-drawer-action=\"add\""),
        "添加电脑不该再出现在抽屉里（它在设置页）"
    );
    assert!(
        REMOTE_FACADE_JS.contains("__APP_SETTINGS__"),
        "设置的地址由壳填（远程页不知道 App 页在哪）"
    );
    assert!(
        SHARED_DRAWER_JS.contains("iconMarkup('settings')"),
        "设置按钮画成图标，不写文字"
    );
}

/// 远程页注入必须内联共享抽屉的 CSS：远程页没有模块加载器，
/// 两端漂移的根因就是各自带一份样式。这条钉住 include_str! 真源被拼进 css_lit。
#[test]
fn control_bar_inlines_shared_drawer_css() {
    let src = source();
    assert!(
        src.contains(r#"include_str!("../../src/drawer/drawer.css")"#),
        "control_bar 必须用 include_str! 引入共享 CSS"
    );
    let css = serde_json::to_string(&format!(
        "{BAR_CSS}\n{REMOTE_FACADE_CSS}\n{SHARED_DRAWER_CSS}{NATIVE_SHELL_CSS}"
    )).unwrap();
    assert!(
        css.contains("--dsh-drawer-paper"),
        "注入的 CSS 要带共享抽屉变量（本地页同一份）"
    );
    assert!(
        css.contains("dsh-drawer-live-card"),
        "注入的 CSS 要带共享浮窗卡片样式"
    );
}

/// 远程页把共享 JS 去掉 ESM export 行后内联求值，window.DshDrawer 必须挂出来，
/// 且 adapter 用 mount() 挂远程抽屉，不再自己画一套。
#[test]
fn control_bar_inlines_shared_drawer_js_and_mounts_adapter() {
    let js = strip_drawer_exports(SHARED_DRAWER_JS);
    assert!(!js.contains("export default api"), "ESM export 行要去掉");
    assert!(
        js.contains("window.DshDrawer = api"),
        "求值后要挂出 window.DshDrawer 全局"
    );
    assert!(
        INJECT_JS.contains("__SHARED_DRAWER_JS__"),
        "INJECT_JS 要留共享 JS 的注入占位"
    );
    assert!(
        REMOTE_FACADE_JS.contains("drawerApi.mount(drawerHost, drawer)"),
        "远程 adapter 要调共享 mount"
    );
    assert!(
        REMOTE_FACADE_JS.contains("existing.__dshMounted") && REMOTE_FACADE_JS.contains("drawer.__dshMounted = true"),
        "重复注入不能再 mount 第二份；已挂载标记要写在根节点上"
    );
}

/// 心跳诊断与子代理下钻：共享 JS 会调这两个 adapter 方法，远程页必须实现，
/// 否则点击心跳条 / 子代理树时 call() 拿到 null，界面没有反应。
#[test]
fn remote_adapter_implements_heartbeat_and_agent_drilldown() {
    assert!(
        SHARED_DRAWER_JS.contains("call(host, 'showHeartbeat', beatServerId)"),
        "共享抽屉要调 showHeartbeat"
    );
    assert!(
        SHARED_DRAWER_JS.contains("call(host, 'openAgentSession', parentSession, agentId)"),
        "共享抽屉要调 openAgentSession"
    );
    assert!(
        REMOTE_FACADE_JS.contains("showHeartbeat: function (serverId)"),
        "远程 adapter 要实现 showHeartbeat（安全 toast，不抛错）"
    );
    assert!(
        REMOTE_FACADE_JS.contains("openAgentSession: function (parentSessionId, agentId)"),
        "远程 adapter 要实现 openAgentSession（走 dshpocket:// 下钻）"
    );
    assert!(
        REMOTE_FACADE_JS.contains("drawerApi.updateStatus(statusMap)"),
        "线路状态只在 mount 后推一次，由共享抽屉的签名拦重复"
    );
}

/// 桌面端保持底栏设计：浮窗入口是底栏胶囊（共享 drawer.js 的 togglePanel），
/// adapter 的 setPanelOpen 把开合转给原生桥。不要把总结条左列入口搬进桌面。
#[test]
fn remote_adapter_uses_capsule_panel_entry() {
    assert!(
        SHARED_DRAWER_JS.contains("data-dsh-drawer-action=\"togglePanel\""),
        "底栏胶囊是浮窗入口"
    );
    assert!(
        !SHARED_DRAWER_JS.contains("data-dsh-drawer-action=\"summaryToggle\""),
        "桌面不做总结条左列入口"
    );
    assert!(
        REMOTE_FACADE_JS.contains("setPanelOpen: function (open) { setPanel(open); }"),
        "adapter 的 setPanelOpen 要把浮窗开合转给原生桥"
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
        SHARED_DRAWER_JS.contains("drawerRoot.classList.add('is-open')"),
        "共享抽屉打开时把 is-open 加到根元素（远程页 mount 同一份）"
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
        "adapter 的 setDrawerOpen 要告诉原生，否则返回手势不知道抽屉是否盖在上面"
    );
    assert!(
        REMOTE_FACADE_JS.contains("catch (e) {}"),
        "桥只在 Android 存在，其它平台必须被 try/catch 兜住"
    );
    assert!(
        REMOTE_FACADE_JS.contains("window.__pocketCloseDrawer = closeDrawer;"),
        "原生返回手势调的是 window.__pocketCloseDrawer"
    );
    // 共享抽屉的 setOpen 调 adapter.setDrawerOpen（内含 tellNative），远程 openDrawer 转调 setOpen。
    let adapter_at = REMOTE_FACADE_JS
        .find("setDrawerOpen: function (open) { tellNative(open); }")
        .expect("adapter 要把开合转给原生");
    let open_at = REMOTE_FACADE_JS.find("function openDrawer()").expect("要有 openDrawer");
    assert!(adapter_at < open_at, "adapter 要定义在 openDrawer 之前");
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

/// 本地页由前端自己画 UI（on_page_load 对它直接 return）：
/// 注入只作用于顶层远程页。这条钉住边界，免得以后有人删掉自己的页面判断。
#[test]
fn local_page_is_not_facade_injected() {
    assert!(
        source().contains(r#"url.contains("tauri.localhost") || url.starts_with("tauri://localhost")"#),
        "on_page_load 必须显式跳过本地页"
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

/// 会话进度：逐线拉取时把机器名、线路名与序号推给原生壳。
/// 普通 collect_sessions 仍不接回调，测试直接调它没有事件副作用。
#[test]
fn session_read_progress_reports_each_line_in_order() {
    let shared = Shared::default();
    {
        let mut st = shared.lock().unwrap();
        st.servers.push(Server {
            id: "p".into(),
            name: "Progress".into(),
            lan_url: "http://127.0.0.1:1".into(),
            lan_pin: "11112222".into(),
            ..Default::default()
        });
    }
    let events = std::sync::Mutex::new(Vec::new());
    let _ = collect_sessions_with(&shared, |ev| events.lock().unwrap().push(ev.clone()));
    let events = events.into_inner().unwrap();
    let reading: Vec<_> = events.iter().filter(|e| e["phase"] == "reading").collect();
    assert_eq!(reading.len(), 1, "一条内网线只发一条读取进度");
    assert_eq!(reading[0]["id"], "p");
    assert_eq!(reading[0]["name"], "Progress");
    assert_eq!(reading[0]["label"], "内网", "线路名用 LineId 的全称");
    assert_eq!(reading[0]["index"], 1);
    assert_eq!(reading[0]["total"], 1);
    assert_eq!(events.last().unwrap()["phase"], "done", "拉完要发完成帧");
}

/// 冷启动名额不能浪费在「地址簿还没加载」的那一次调用上。
#[test]
fn cold_recompute_claim_waits_for_nonempty_address_book() {
    let flag = AtomicBool::new(false);
    let claim = crate::native_bridge::claim_cold_sessions;
    assert!(!claim(true, 0, &flag), "0 台机器时不消耗强制名额");
    assert!(!flag.load(Ordering::Relaxed), "名额要留给地址簿就位后的调用");
    assert!(claim(true, 2, &flag), "两台机器时立刻重算");
    assert!(!claim(true, 2, &flag), "同一进程只强制一次");
    assert!(!claim(false, 2, &AtomicBool::new(false)), "缓存已有快照时不需要强制");
}

/// 单台机器的短超时必须真的短。ureq 的连接/读取超时之外，还要能被预算收紧。
#[test]
fn session_fetch_honors_short_budget() {
    use std::io::{Read, Write};
    use std::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let slow = std::thread::spawn(move || {
        if let Ok(stream) = listener.accept().map(|(s, _)| s) {
            let mut stream = stream;
            let mut buf = [0u8; 128];
            let _ = stream.read(&mut buf);
            std::thread::sleep(Duration::from_millis(1500));
            let _ = stream.write_all(b"HTTP/1.1 500 \r\nContent-Length: 0\r\n\r\n");
        }
    });
    let started = Instant::now();
    let result = fetch_sessions("lan", &format!("http://127.0.0.1:{port}"), "11112222", 300);
    let elapsed = started.elapsed();
    slow.join().unwrap();
    assert!(result.is_err(), "慢机应超时而不是等到它回包");
    assert!(elapsed < Duration::from_millis(900), "300ms 预算实测 {:?}", elapsed);
}

/// 只有冷启动才推逐台中间态；后台重算走最终快照，避免横幅反复闪。
#[test]
fn partial_snapshots_only_on_cold_start() {
    assert!(sessions_snapshot_is_empty(&serde_json::json!({ "servers": [] })));
    assert!(sessions_snapshot_is_empty(&serde_json::json!({})), "没有快照字段也算冷");
    assert!(!sessions_snapshot_is_empty(
        &serde_json::json!({ "servers": [{ "id": "x" }] })
    ));
}

/// 缓存底稿是中间态，最终快照不是。抽屉靠这个字段区分要不要画离线横幅。
#[test]
fn sessions_snapshot_marks_pending_state() {
    let shared = Shared::default();
    let base = cached_sessions_payload(&shared);
    assert_eq!(base["pending"], true, "缓存底稿要标成进行中");
    let final_payload = collect_sessions(&shared);
    assert_eq!(final_payload["pending"], false, "拉完的快照不能再标进行中");
}

/// 两台机器同时慢时不该把各自的等待串起来：并行拉取后总耗时≈最慢那台。
#[test]
fn sessions_fetch_runs_machines_in_parallel() {
    use std::io::{Read, Write};
    use std::net::TcpListener;

    let listeners: Vec<_> = (0..2)
        .map(|_| TcpListener::bind("127.0.0.1:0").unwrap())
        .collect();
    let ports: Vec<u16> = listeners.iter().map(|l| l.local_addr().unwrap().port()).collect();
    let slow: Vec<_> = listeners
        .into_iter()
        .map(|listener| {
            std::thread::spawn(move || {
                if let Ok(stream) = listener.accept().map(|(s, _)| s) {
                    let mut stream = stream;
                    let mut buf = [0u8; 128];
                    let _ = stream.read(&mut buf);
                    std::thread::sleep(Duration::from_millis(1200));
                    let _ = stream.write_all(b"HTTP/1.1 500 \r\nContent-Length: 0\r\n\r\n");
                }
            })
        })
        .collect();

    let shared = Shared::default();
    {
        let mut st = shared.lock().unwrap();
        for (i, port) in ports.iter().enumerate() {
            st.servers.push(Server {
                id: format!("m{i}"),
                name: format!("Machine{i}"),
                lan_url: format!("http://127.0.0.1:{port}"),
                lan_pin: "11112222".into(),
                ..Default::default()
            });
        }
    }
    let started = Instant::now();
    let payload = collect_sessions(&shared);
    let elapsed = started.elapsed();
    for handle in slow {
        handle.join().unwrap();
    }
    assert_eq!(payload["servers"].as_array().unwrap().len(), 2, "两台都要出快照条目");
    assert!(
        elapsed < Duration::from_millis(2000),
        "两台各等 1200ms，串行会超过 2s，实测 {:?}",
        elapsed
    );
}

/// 远程页抽屉按「电脑 → 工作区 → 会话」分组：分组数据必须由壳注入（LINKS + SNAPSHOT）。
#[test]
fn facade_drawer_groups_sessions_under_each_machine() {
    assert!(
        REMOTE_FACADE_JS.contains("var LINKS = __LINKS__") && REMOTE_FACADE_JS.contains("var SNAPSHOT = __SESSIONS__"),
        "adapter 需要壳注入的机器表与会话快照，否则只能显示当前这台"
    );
    assert!(
        SHARED_DRAWER_JS.contains("data-server-id="),
        "共享抽屉把会话按机器 id 归组（远程页 mount 同一份）"
    );
    assert!(
        SHARED_DRAWER_JS.contains("dsh-drawer-server"),
        "每台电脑是共享抽屉里的一个 server 分组"
    );
}

/// 空白会话（还没发过一句）只在它就是当前打开那条时出现——和宿主 sessionVisible 一致。
/// 否则同一个工作区下会同时挂出好几条「新会话」，用户看到的是一模一样的行。
#[test]
fn facade_drawer_hides_blank_sessions_except_the_current_one() {
    assert!(
        SHARED_DRAWER_JS.contains("s.blank && id !== current"),
        "共享抽屉把空白会话按「是不是当前这条」过滤"
    );
    assert!(
        SHARED_DRAWER_JS.contains("var current = currentSessionId(host);"),
        "过滤要用 adapter 的当前会话 id"
    );
}

/// 会话行下面显示它用的模型：品牌图标取自随包的 brand-marks.json。
#[test]
fn facade_drawer_shows_the_model_each_session_uses() {
    assert!(
        SHARED_DRAWER_JS.contains("platformMarkup(platform)"),
        "共享抽屉渲染平台图标（远程页 mount 同一份）"
    );
    assert!(
        SHARED_DRAWER_JS.contains("dsh-drawer-model"),
        "共享抽屉要能把 model 画成标签"
    );
    assert!(
        SHARED_DRAWER_JS.contains("var model = s.model || {};"),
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
        REMOTE_FACADE_JS.contains("sessionStorage.getItem('pd-ws-fold')"),
        "远程 adapter 把折叠态存进 sessionStorage 的 pd-ws-fold"
    );
    assert!(
        REMOTE_FACADE_JS.contains("sessionStorage.getItem('pd-ws-fold')")
            && REMOTE_FACADE_JS.contains("sessionStorage.setItem('pd-ws-fold'"),
        "折叠状态要读也要写，否则关掉抽屉再开就复位"
    );
    assert!(
        SHARED_DRAWER_JS.contains("function setFolded(host, serverId, wsId, value)"),
        "共享抽屉通过 adapter 的 getCollapsed/setCollapsed 切换折叠态"
    );
    assert!(
        REMOTE_FACADE_JS.contains("function saveFold()"),
        "折叠写盘留在 adapter 的 setCollapsed 里"
    );
    assert!(
        SHARED_DRAWER_JS.contains("if (!folded) html += renderSessions("),
        "共享抽屉收起的项目不建会话行，展开时由 renderIfChanged 重建"
    );
    assert!(
        SHARED_DRAWER_CSS.contains("dsh-drawer-caret"),
        "折叠箭头样式由共享 CSS 提供"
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

/// 积分数值来自本包 client 发布到 window.__DCC_CREDITS__ 的快照；面板开着时按 at 轮询刷新。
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


/// App 右侧栏的三窗口额度来自积分快照的 goQuota 字段，缺字段就整节隐藏。
#[test]
fn facade_right_drawer_reads_go_quota() {
    assert!(
        REMOTE_FACADE_JS.contains("data.goQuota"),
        "额度只能读积分快照里的 goQuota，抽屉不自己拉接口"
    );
    assert!(
        REMOTE_FACADE_JS.contains("function buildGoQuota("),
        "要有独立的三圆环构建函数，别和积分列表混在一起"
    );
    assert!(
        REMOTE_FACADE_JS.contains("rGoQuota.style.display = 'none'"),
        "读不到额度时整节隐藏，不画空卡或假 0"
    );
    assert!(
        REMOTE_FACADE_JS.contains("'|Q:' + quotaStr") && REMOTE_FACADE_JS.contains("quotaStr"),
        "额度变化要进重画签名，否则圆环会停在旧读数"
    );
    assert!(
        REMOTE_FACADE_CSS.contains(".pr-go-ring{") && REMOTE_FACADE_CSS.contains(".pr-go-rings{"),
        "三圆环要有独立样式，不复用积分表格类名"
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
    let v = nav_state_payload(&shared, "web");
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
    let v = nav_state_payload(&shared, "web");
    assert_eq!(v["consistent"], false, "权威与 active 不一致必须被验证钩子抓到");
}

#[test]
fn nav_state_payload_carries_view_mode_and_page_kind() {
    // 验证钩子与订阅者同一份 ViewState 投影：authority 必须带 viewMode/pageKind，
    // 且原生本地页（http）也要标成 localApp，不再靠 scheme 猜。
    let shared = nav_shared();
    set_nav_target(
        &shared, "s-a".into(), "sess-1".into(), "".into(),
        "lan".into(), 47821, "http://tauri.localhost/?pocket_view=chat".into(),
    );
    let v = nav_state_payload(&shared, "native");
    assert_eq!(v["authority"]["viewMode"], "native", "viewMode 来自权威 settings");
    assert_eq!(v["authority"]["pageKind"], "localApp", "原生落地页即使 http 也要标 localApp");
    assert_eq!(v["authority"]["serverId"], "s-a");
    assert_eq!(v["authority"]["sessionId"], "sess-1");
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

// ---------- 平台名：学到一次就写回地址簿，离线图标靠它 ----------

fn address_book(entries: &[(&str, &str)]) -> Vec<Server> {
    entries
        .iter()
        .map(|(id, platform)| Server {
            id: (*id).to_string(),
            platform: (*platform).to_string(),
            ..Default::default()
        })
        .collect()
}

#[test]
fn adopt_platform_writes_only_when_value_changes() {
    let mut servers = address_book(&[("mac", ""), ("inf", "")]);
    assert!(adopt_platform(&mut servers, "mac", "darwin"), "第一次学到要写回");
    assert_eq!(servers[0].platform, "darwin");
    assert!(!adopt_platform(&mut servers, "mac", "darwin"), "同一个值不得重复写盘");
    assert!(!adopt_platform(&mut servers, "nope", "win32"), "地址簿里没有的机器不新建条目");
    assert_eq!(servers.len(), 2, "未知 id 不会多出一条");
    assert!(!adopt_platform(&mut servers, "inf", "   "), "空平台不是真值");
    assert_eq!(servers[1].platform, "", "空值不落盘");
}

#[test]
fn keep_learned_platform_survives_web_save() {
    let existing = Server {
        id: "mac".into(),
        platform: "darwin".into(),
        ..Default::default()
    };
    let mut incoming = Server {
        id: "mac".into(),
        name: "Mac".into(),
        ..Default::default()
    };
    keep_learned_platform(&mut incoming, &existing);
    assert_eq!(incoming.platform, "darwin", "网页设置页不带 platform，不能把学到的清掉");

    let mut explicit = Server {
        id: "mac".into(),
        platform: "win32".into(),
        ..Default::default()
    };
    keep_learned_platform(&mut explicit, &existing);
    assert_eq!(explicit.platform, "win32", "显式给了值就按给的存");
}

// ---------- 开会话选线：不能沿用已失效的 active 中转 ----------

#[test]
fn open_session_prefers_lan_over_stale_relay_active() {
    let shared = nav_shared();
    {
        let mut st = shared.lock().unwrap();
        st.active = Some(("s-a".into(), "relay".into()));
        st.status.insert("s-a".into(), LineStatus {
            channel: "relay".into(),
            reachable: true,
            lan_ok: true,
            lan_ms: 8,
            // 缓存还没更新：中转入口其实已经关了，真机上导航拿到 503。
            wan_ok: true,
            wan_ms: 120,
            ..Default::default()
        });
    }
    assert_eq!(
        known_line(&shared, "s-a").as_deref(),
        Some("lan"),
        "开会话要按选线优先级取第一条可用线路，不能沿用已失效的 active 中转"
    );
}

#[test]
fn open_session_keeps_relay_when_lan_is_down() {
    let shared = nav_shared();
    {
        let mut st = shared.lock().unwrap();
        st.active = Some(("s-a".into(), "relay".into()));
        st.status.insert("s-a".into(), LineStatus {
            lan_ok: false,
            wan_ok: true,
            wan_ms: 120,
            ..Default::default()
        });
    }
    assert_eq!(
        known_line(&shared, "s-a").as_deref(),
        Some("relay"),
        "内网不通时仍要能回落到中转"
    );
}

#[test]
fn slow_link_timeouts_are_wide_enough() {
    assert!(
        PROBE_TIMEOUT_WAN_MS >= 3_000,
        "中转探针 1.5 秒太短，真机最慢 2072ms 被误判 dead"
    );
    assert!(
        SESSIONS_TIMEOUT_MS >= 5_000,
        "会话列表 2.5 秒太短，中转抖动时抽屉一直转圈"
    );
}

#[test]
fn cold_start_without_probe_prefers_lan() {
    assert_eq!(
        default_line_without_probe(true, true, true),
        Some("lan"),
        "冷启动没有探测结论时按偏好先走内网，别默认中转再等看门狗十几秒"
    );
}

#[test]
fn cold_start_without_probe_uses_relay_only_when_lan_unavailable() {
    assert_eq!(default_line_without_probe(false, true, true), Some("wan"), "蜂窝上先走中转");
    assert_eq!(default_line_without_probe(true, false, true), Some("wan"), "没配内网地址就走中转");
    assert_eq!(default_line_without_probe(true, true, false), Some("lan"), "没配中转也要能开");
    assert_eq!(default_line_without_probe(true, false, false), None, "一条地址都没有才报错");
}

#[test]
fn nav_503_falls_back_to_lan_without_waiting_for_watchdog() {
    let mut state = switch::SwitchState::default();
    let status = LineStatus {
        lan_ok: true,
        lan_ms: 8,
        // 缓存还标着通，但导航已从这条中转拿到 503。
        wan_ok: true,
        wan_ms: 120,
        ..Default::default()
    };
    assert_eq!(
        fallback_line_after_nav_failure(&mut state, 1_000, line::LineId::Relay, &status),
        Some((line::LineId::Lan, switch::SwitchReason::Dead)),
        "503 要当场回内网，不等看门狗下一轮探测"
    );
}

#[test]
fn nav_503_without_alternative_does_not_switch() {
    let mut state = switch::SwitchState::default();
    let status = LineStatus {
        lan_ok: false,
        wan_ok: true,
        wan_ms: 120,
        ..Default::default()
    };
    assert_eq!(
        fallback_line_after_nav_failure(&mut state, 1_000, line::LineId::Relay, &status),
        None,
        "没有别的可用线路时不要瞎换，免得反复导航"
    );
}

// ---------- 审计 H-13 / H-14：取数错误的 4xx 与 live 归属 ----------
// 本机一次性 HTTP 服务：不发外网、不依赖固定端口，UREQ 自己解析回包。

fn serve_http_once(status: u16, body: &str) -> (String, std::thread::JoinHandle<()>) {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let body = body.to_string();
    let thread = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut buf = [0u8; 2048];
        let _ = stream.read(&mut buf);
        let reason = match status {
            401 => "Unauthorized",
            403 => "Forbidden",
            404 => "Not Found",
            429 => "Too Many Requests",
            _ => "Service Unavailable",
        };
        let head = format!(
            "HTTP/1.1 {status} {reason}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        let _ = stream.write_all(head.as_bytes());
        let _ = stream.write_all(body.as_bytes());
        let _ = stream.flush();
    });
    (format!("http://{addr}/"), thread)
}

fn status_error(status: u16, body: &str) -> ureq::Error {
    let (url, thread) = serve_http_once(status, body);
    let err = build_probe_agent(2000).get(&url).call().unwrap_err();
    thread.join().unwrap();
    err
}

/// ureq 把 4xx 当 Err(Status)。以前 H-13 只翻译 5xx，4xx 落到 code 0，
/// 于是 fetch_sessions 里 401/403/429 的冷却分支全是死代码。
#[test]
fn audit_h13_fetch_call_error_preserves_auth_status_codes() {
    for code in [401, 403, 429] {
        let (got, _) = fetch_call_error(status_error(code, ""), 2000);
        assert_eq!(got, code, "{code} 必须原样回传，否则密码冷却分支永远走不到");
    }
}

/// 5xx 的正文人话不能被 4xx 修补顺手抹掉（中转未连接那句提示还在）。
#[test]
fn audit_h13_fetch_call_error_keeps_5xx_body_note() {
    let (code, note) = fetch_call_error(status_error(503, "dsh-pocket 未连接"), 2000);
    assert_eq!(code, 503);
    assert!(note.contains("电脑端"), "5xx 正文里的人话要保留，实测: {note}");
}

fn live_doc(total: u32, available: bool) -> String {
    serde_json::json!({
        "sessionId": "sess-x",
        "available": available,
        "generatedAt": 1_700_000_000_000u64,
        "todos": { "total": total, "pending": 0, "inProgress": 0, "completed": 0, "items": [], "segments": [] },
        "agents": { "total": 0, "running": 0, "rows": [], "members": [] }
    })
    .to_string()
}

/// 服务线程不 join：归属绑定之后，另一台机器本来就不该收到请求。
/// 客户端拿回响应即证明服务线程跑完；join 一台「不该被访问」的机器会永远卡住。
fn live_server(body: &str) -> String {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let body = body.to_string();
    std::thread::spawn(move || {
        if let Ok((mut stream, _)) = listener.accept() {
            let mut buf = [0u8; 2048];
            let _ = stream.read(&mut buf);
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = stream.write_all(head.as_bytes());
            let _ = stream.write_all(body.as_bytes());
            let _ = stream.flush();
        }
    });
    format!("http://{addr}/")
}

fn live_shared(a_base: &str, b_base: &str, nav_session: &str, owner: &str) -> Shared {
    let shared: Shared = Arc::new(Mutex::new(AppState::default()));
    {
        let mut st = shared.lock().unwrap();
        let mut a = server();
        a.id = "s1".into();
        a.lan_url = a_base.to_string();
        a.wan_url.clear(); // 只留内网候选：测试不碰外网 DNS
        let mut b = server();
        b.id = "s2".into();
        b.lan_url = b_base.to_string();
        b.wan_url.clear();
        st.servers = vec![a, b];
        st.nav_target = Some(NavTarget {
            seq: 1,
            server_id: owner.to_string(),
            session_id: nav_session.to_string(),
            workspace: "ws".into(),
            channel: "lan".into(),
            relay_port: 0,
            url: String::new(),
        });
    }
    shared
}

/// H-14：会话在 B 上跑，A 也回 200 + 空投影。旧实现拿第一台就返回，
/// 底栏把 B 的 3 条任务画成 0。必须按归属机器取数。
#[test]
fn audit_h14_live_counts_uses_the_owner_instead_of_first_200() {
    let a_base = live_server(&live_doc(0, true));
    let b_base = live_server(&live_doc(3, true));
    let shared = live_shared(&a_base, &b_base, "sess-x", "s2");
    let doc = fetch_live_counts(&shared, "sess-x").expect("归属机器有真实计数，不能返回 None");
    assert_eq!(doc["todos"]["total"], 3, "必须读 B（会话归属机器），不是先答 200 的 A");
}

/// H-14：available:false = 这台宿主读不到。不能把它翻译成「0 个任务」。
#[test]
fn audit_h14_live_counts_rejects_unavailable_response() {
    let a_base = live_server(&live_doc(0, false));
    let b_base = live_server(&live_doc(3, true));
    let shared = live_shared(&a_base, &b_base, "sess-x", "s1");
    assert!(
        fetch_live_counts(&shared, "sess-x").is_none(),
        "available:false 不是 0 个任务，底栏应静默保持原样"
    );
}

/// nav_target 没写全时，归属也能从会话快照补出来；认不出就给空，绝不猜第一台。
#[test]
fn audit_h14_live_owner_from_snapshot_and_empty_when_unknown() {
    let mut st = AppState::default();
    st.sessions_snapshot = sessions_fixture();
    assert_eq!(live_owner_ids(&st, "sess-c"), vec!["s1".to_string()]);
    assert!(live_owner_ids(&st, "不存在").is_empty(), "快照里没有就别猜归属");
    st.nav_target = Some(NavTarget {
        seq: 1,
        server_id: "s2".into(),
        session_id: "sess-c".into(),
        workspace: "ws".into(),
        channel: "lan".into(),
        relay_port: 0,
        url: String::new(),
    });
    assert_eq!(live_owner_ids(&st, "sess-c")[0], "s2", "nav_target 是权威，排在快照前面");
}

/// 回包不可信的三类形状都不能当真实计数（available:false / 会话不符 / 空投影）。
#[test]
fn audit_h14_live_counts_doc_rejects_untrustworthy_shapes() {
    let good = live_doc(2, true);
    let doc: serde_json::Value = serde_json::from_str(&good).unwrap();
    assert!(live_counts_doc(doc.clone(), "sess-x").is_some());
    assert!(live_counts_doc(doc, "别的会话").is_none(), "会话不符不能用");
    let unavailable: serde_json::Value = serde_json::from_str(&live_doc(0, false)).unwrap();
    assert!(live_counts_doc(unavailable, "sess-x").is_none());
    let empty: serde_json::Value = serde_json::from_str(r#"{"sessionId":"sess-x","available":true}"#).unwrap();
    assert!(live_counts_doc(empty, "sess-x").is_none(), "没有 todos/agents 是空投影");
}

// ---------- 审计 H-15 / H-16：预检结论分槽 + 等齐回退线 ----------

/// H-15：Tailcat 预检没有 I/O，结论恒 None。它和 Relay 共用 WAN PIN，
/// 但绝不能把 Relay 已经拿到的 Some(false) 覆盖掉，否则轮换后的 WAN PIN 被漏掉。
#[test]
fn audit_h15_tailcat_verdict_cannot_mask_relay_wan_slot() {
    let mut v = PinVerdicts::default();
    apply_precheck(&mut v, Precheck::PinWan(Some(false))); // relay：PIN 已作废
    apply_precheck(&mut v, Precheck::PinTailcat(None)); // tailcat：零 I/O，无结论
    assert_eq!(v.wan, Some(false), "tailcat 的 None 不能盖掉 relay 的密码结论");
    assert!(v.wan_done && v.tailcat_done, "两个槽各自记到达，别混成一个");
    assert_eq!(v.tailcat, None, "tailcat 槽只放自己的结果");
}

#[test]
fn audit_h15_tailcat_shares_the_wan_pin_slot() {
    assert!(line_uses_wan_pin("tailcat"), "Tailcat 吃中转密码");
    assert!(line_uses_wan_pin("relay"));
    assert!(line_uses_wan_pin("wan"));
    assert!(!line_uses_wan_pin("lan"), "内网仍用自己的密码");
}

/// H-16：本线结论到了不能马上收尾；回退线的结论也要等到，
/// 否则「本线密码错 + 另一条线还可用」会被误报成密码变了。
#[test]
fn audit_h16_relay_decision_waits_for_lan_fallback_verdict() {
    let mut v = PinVerdicts::default();
    apply_precheck(&mut v, Precheck::PinWan(Some(false)));
    assert!(
        !precheck_verdicts_ready("relay", true, true, true, &v),
        "只拿到 relay 结论就收尾，会漏掉 lan 的回退机会"
    );
    apply_precheck(&mut v, Precheck::PinLan(Some(true)));
    assert!(precheck_verdicts_ready("relay", true, true, true, &v));
}

#[test]
fn audit_h16_lan_decision_waits_for_wan_fallback_verdict() {
    let mut v = PinVerdicts::default();
    apply_precheck(&mut v, Precheck::PinLan(Some(false)));
    assert!(!precheck_verdicts_ready("lan", true, true, true, &v));
    apply_precheck(&mut v, Precheck::PinWan(Some(true)));
    assert!(precheck_verdicts_ready("lan", true, true, true, &v));
}

#[test]
fn audit_h16_probe_and_unconfigured_line_do_not_block() {
    let mut v = PinVerdicts::default();
    apply_precheck(&mut v, Precheck::PinWan(Some(true)));
    assert!(
        !precheck_verdicts_ready("relay", false, false, true, &v),
        "内网探测还没回来，不能提前定线"
    );
    assert!(
        precheck_verdicts_ready("relay", true, false, true, &v),
        "没配内网密码就没有回退候选，不必白等"
    );
}

// ---------- 中危 M-18..M-24（先红后绿） ----------

/// M-18：WebView 的 fetch 是异步的，序号必须在 fetch 前领好并原样带回。
/// 回写时再领号，慢的旧 fetch 就会拿到更大的号覆盖新探测。
#[test]
fn mid_rust_webview_probe_carries_seq_reserved_before_fetch() {
    let mut st = AppState::default();
    st.servers.push(Server { id: "s1".into(), ..Default::default() });
    store_probe(
        &mut st,
        "s1",
        LineStatus { channel: "lan".into(), reachable: true, ms: 8, ..Default::default() },
        100,
    );
    // JS 在 fetch 前领到 101，fetch 完成后带回来。当前代码不认这个字段，
    // 会在回写时重新领一个比 100 小的序号，把新探测覆盖掉。
    let patch: ProbeStatusPatch =
        serde_json::from_str(r#"{"seq":101,"channel":"relay","reachable":true,"ms":9}"#).unwrap();
    let out = apply_webview_fallback(&mut st, "s1", patch).unwrap();
    assert_eq!(out.channel, "relay", "fetch 前领的序号必须原样参与仲裁");
}

#[test]
fn mid_rust_webview_probe_late_write_loses_to_newer_probe() {
    let mut st = AppState::default();
    st.servers.push(Server { id: "s1".into(), ..Default::default() });
    let seq_a = reserve_probe_seq(&mut st); // fetch A 先领号
    let seq_b = reserve_probe_seq(&mut st); // fetch B 后领号
    store_probe(
        &mut st,
        "s1",
        LineStatus { channel: "relay".into(), reachable: true, ms: 5, ..Default::default() },
        seq_b,
    );
    let patch: ProbeStatusPatch =
        serde_json::from_str(&format!(r#"{{"seq":{seq_a},"channel":"lan","reachable":true,"ms":9}}"#)).unwrap();
    let out = apply_webview_fallback(&mut st, "s1", patch).unwrap();
    assert_eq!(out.channel, "relay", "迟到的旧 fetch 回写不能覆盖新探测");
}

#[test]
fn mid_rust_webview_probe_seq_helper_uses_provided_or_reserves() {
    let mut st = AppState::default();
    st.servers.push(Server { id: "s1".into(), ..Default::default() });
    let no_seq = ProbeStatusPatch { channel: "lan".into(), ..Default::default() };
    apply_webview_fallback(&mut st, "s1", no_seq).unwrap();
    assert_eq!(st.probe_seq_next, 1, "没带序号时仍按就地领号兼容旧调用方");
    let with_seq = ProbeStatusPatch { seq: 42, channel: "lan".into(), ..Default::default() };
    apply_webview_fallback(&mut st, "s1", with_seq).unwrap();
    assert_eq!(st.probe_seq_next, 1, "带了序号就不再重复领号");
    assert_eq!(st.probe_seq.get("s1"), Some(&42), "带回来的序号原样落进仲裁表");
}

/// M-19：桌面端页面已在内存、手机端页面就在同一台机器时，都不走 connect_to。
/// 这两条快路径也必须先写导航权威，否则产物/SSE 订阅仍挂在上一台电脑的会话上。
#[test]
fn mid_rust_injected_session_fast_path_updates_nav_authority() {
    let shared = nav_shared();
    let seq0 = set_nav_target(
        &shared, "s-a".into(), "sess-old".into(), "".into(), "lan".into(), 0,
        "http://127.0.0.1:3081/?token=x".into(),
    );
    let gen0 = shared.lock().unwrap().artifacts_bus.gen();
    let seq1 = sync_nav_target_for_injected_session(&shared, "s-a", "sess-new", "ws-9", "lan");
    let st = shared.lock().unwrap();
    assert!(seq1 > seq0, "快路径也要拿到新的导航序号");
    let t = st.nav_target.as_ref().unwrap();
    assert_eq!(t.session_id, "sess-new", "权威必须记本次点开的会话");
    assert_eq!(t.workspace, "ws-9");
    assert_eq!(t.url, "http://127.0.0.1:3081/?token=x", "没有导航就不该换页面地址");
    assert_eq!(st.active, Some(("s-a".into(), "lan".into())), "active 派生要跟着权威走");
    assert!(st.artifacts_bus.gen() > gen0, "会话变了必须 bump 产物订阅 gen");
}

/// M-20：探测是并发的，循环开头那份 active 在探测期间可能已经被用户换了。
/// 恢复判定必须用探测写回后重新读到的 active。
#[test]
fn mid_rust_recovery_uses_active_reread_after_probes() {
    let shared = nav_shared();
    {
        let mut st = shared.lock().unwrap();
        st.active = Some(("s-b".into(), "lan".into()));
    }
    let snapshot = Some(("s-a".into(), "lan".into())); // 循环开头的旧快照
    let mut cur = HashMap::new();
    cur.insert("s-a".into(), status(true, false));
    cur.insert("s-b".into(), status(true, false));
    let servers = shared.lock().unwrap().servers.clone();
    let mut last_key = Some(("s-a".into(), "lan".into()));
    let mut last_online = Some(false);
    let active_now = recovery_active_after_probes(&shared, &snapshot);
    let got = recovery_after_probes(
        &active_now, true, &cur, &servers, &mut last_key, &mut last_online,
    );
    assert!(got.is_none(), "换机那一轮只重建基线，不导航");
    assert_eq!(last_key, Some(("s-b".into(), "lan".into())), "基线要跟到探测后的新机器");
    assert_eq!(last_online, None, "基线重建后没有上一轮通断可比");

    // 下一轮：循环开头的快照仍是旧的 s-a，但 active 已经是 s-b，且上一轮 s-b 是离线。
    // 恢复必须打在新机器上，不能被快照带回 s-a。
    last_online = Some(false);
    let got = recovery_after_probes(
        &active_now, true, &cur, &servers, &mut last_key, &mut last_online,
    );
    assert_eq!(
        got.as_ref().map(|(id, _, _)| id.as_str()),
        Some("s-b"),
        "探测期间换了机器，恢复必须按重新读到的 active 走"
    );
}

#[test]
fn mid_rust_recovery_baseline_drops_when_active_cleared() {
    let shared = nav_shared();
    let snapshot = Some(("s-a".into(), "lan".into()));
    let mut cur = HashMap::new();
    cur.insert("s-a".into(), status(true, false));
    let servers = shared.lock().unwrap().servers.clone();
    let mut last_key = Some(("s-a".into(), "lan".into()));
    let mut last_online = Some(false);
    let active_now = recovery_active_after_probes(&shared, &snapshot);
    let got = recovery_after_probes(
        &active_now, false, &cur, &servers, &mut last_key, &mut last_online,
    );
    assert!(got.is_none(), "active 清空后不恢复旧会话");
    assert_eq!(last_online, Some(false), "没有 active 时不动基线");
}

/// M-23：没有 active 线路时留下的换网信号会在下次连接时绕过切换冷却。
#[test]
fn mid_rust_net_change_pending_only_with_active_line() {
    let mut st = AppState::default();
    mark_network_changed(&mut st);
    assert!(!st.net_changed_pending, "没有 active 就不该留一个无人消费的换网信号");
    st.active = Some(("s1".into(), "lan".into()));
    mark_network_changed(&mut st);
    assert!(st.net_changed_pending, "有 active 时仍要标记换网，供本轮切线使用");
}

#[test]
fn mid_rust_net_change_pending_is_consumed_once() {
    let mut st = AppState::default();
    st.net_changed_pending = true;
    assert!(!consume_net_changed(&mut st), "没有 active 时直接丢弃");
    st.active = Some(("s1".into(), "lan".into()));
    st.net_changed_pending = true;
    assert!(consume_net_changed(&mut st));
    assert!(!consume_net_changed(&mut st), "一次换网只能消费一次");
}

/// M-24：写盘失败时不能对外报新模式，也不能广播；权威留在磁盘上。
#[test]
fn mid_rust_view_mode_write_failure_keeps_disk_authority() {
    let (mode, emit) = view_mode_write_outcome(&Ok(()), "native", "web");
    assert_eq!(mode, "native");
    assert!(emit, "写盘成功才广播新模式");

    let (mode, emit) = view_mode_write_outcome(&Err("写设置失败：磁盘满".into()), "native", "web");
    assert_eq!(mode, "web", "写盘失败必须回到磁盘权威");
    assert!(!emit, "写盘失败不许广播新模式");
}

// ---------- 审计低危项 L-7 / L-8 / L-9 ----------

/// L-7：没命中槽位时要先放开 RELAY_SLOTS，再进两轮 300ms TCP 探测。
/// 持锁探测会把 relaySlots / rememberRelayPort 一起堵在后面。
#[test]
fn audit_l7_relay_addr_for_frees_slots_lock_before_probe() {
    use std::sync::mpsc;
    use std::time::Duration;

    let (entered_tx, entered_rx) = mpsc::channel::<()>();
    let (answer_tx, answer_rx) = mpsc::channel::<bool>();
    let watcher = std::thread::spawn(move || {
        let _ = entered_rx.recv();
        let mut acquired = false;
        // 探测最长两轮 300ms；这里只等 500ms，持锁就一定抢不到。
        for _ in 0..50 {
            if RELAY_SLOTS.try_lock().is_ok() {
                acquired = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let _ = answer_tx.send(acquired);
    });

    let (ip, port) = relay_addr_with_probe("audit-l7-unknown-machine", || {
        let _ = entered_tx.send(());
        let acquired = answer_rx
            .recv_timeout(Duration::from_secs(2))
            .unwrap_or(false);
        assert!(acquired, "探测期间必须已释放 RELAY_SLOTS，否则槽位上报会被两轮 300ms 探测堵住");
        0
    });
    watcher.join().expect("观察线程应正常退出");
    assert_eq!(port, 0, "注入的探测端口原样返回");
    assert_eq!(ip, RELAY_IP_A, "端口 0 落在 A 槽地址");
}

/// L-8：时钟回跳后 slot 里留下未来时刻，不能让后台任务被永久丢弃。
#[test]
fn audit_l8_spawn_throttled_survives_backward_clock_jump() {
    use std::sync::atomic::AtomicU64;
    use std::sync::mpsc;
    use std::time::Duration;

    let slot = AtomicU64::new(u64::MAX); // 旧实现里这是未来的 wall-clock 毫秒
    let (tx, rx) = mpsc::channel::<()>();
    native_bridge::spawn_throttled(&slot, 50, move || {
        let _ = tx.send(());
    });
    assert!(
        rx.recv_timeout(Duration::from_secs(2)).is_ok(),
        "时钟回跳后仍要认领后台任务，不能因 saturating_sub 恒为 0 就全丢"
    );

    let (tx2, rx2) = mpsc::channel::<()>();
    native_bridge::spawn_throttled(&slot, 60_000, move || {
        let _ = tx2.send(());
    });
    assert!(
        rx2.recv_timeout(Duration::from_millis(100)).is_err(),
        "刚认领过的 slot 在间隔内不能起第二份任务"
    );
}

/// L-9：等级标签取时间戳后的固定位置，正文里出现 [INFO] 不能把 ERROR 行归进 info。
#[test]
fn audit_l9_level_from_line_reads_fixed_tag_only() {
    assert_eq!(
        native_log::level_from_line("2026-01-01 00:00:00 [ERROR] 回包正文里也写了 [INFO]"),
        Some(native_log::Level::Error),
        "ERROR 行正文含 [INFO] 时仍要判成 error"
    );
    assert_eq!(
        native_log::level_from_line("2026-01-01 00:00:00 [WARN] 提到 [INFO] 与 [ERROR]"),
        Some(native_log::Level::Warn),
        "WARN 行正文含其它标签时仍要判成 warn"
    );
    assert_eq!(
        native_log::level_from_line("2026-01-01 00:00:00 正文里有 [INFO] 但没有标签"),
        None,
        "固定位置没有标签就不能靠正文猜等级"
    );
}

/// 桌面本地页必须拿到自定义命令授权。
/// 少这一条时 Tauri 拒绝 list_servers，main.js 顶层 await 中断，
/// 首启整页按钮全部无响应（2026-12-01 实测）。
#[test]
fn desktop_capability_grants_app_commands() {
    let caps = include_str!("../capabilities/default.json");
    assert!(
        caps.contains("remote-embed-panel"),
        "capabilities/default.json 必须授予 remote-embed-panel，否则本地页所有自定义命令被拒绝"
    );
}

/// 桌面端更新按钮调用 @tauri-apps/plugin-updater 的 check/download/install。
/// 少这一条时 Tauri ACL 拒绝命令，界面报
/// "Command plugin:updater|check not allowed by ACL"（2026-12-02 实测）。
/// updater 只在桌面壳注册（lib.rs 的 #[cfg(desktop)]），所以权限必须留在桌面专属能力里：
/// 放进全平台的 default.json 会让安卓构建直接失败（Permission updater:default not found）。
#[test]
fn desktop_capability_grants_updater_commands() {
    let desktop = include_str!("../capabilities/desktop.json");
    assert!(
        desktop.contains("updater:default"),
        "capabilities/desktop.json 必须授予 updater:default，否则桌面端更新会被 ACL 拒绝"
    );
    assert!(
        !include_str!("../capabilities/default.json").contains("updater:default"),
        "updater:default 不能放回 default.json：安卓没编译 updater 插件，构建会报 Permission updater:default not found"
    );
}

/// 桌面平台适配层：media.pick 走 dialog 选文件、fs 只读文件。
/// 权限只放 desktop profile，安卓壳没编译 dialog/fs 插件，放 default.json 会让构建失败。
#[test]
fn desktop_capability_scopes_dialog_and_fs() {
    let desktop = include_str!("../capabilities/desktop.json");
    let default = include_str!("../capabilities/default.json");
    assert!(
        desktop.contains("dialog:default") && desktop.contains("fs:allow-read-file"),
        "capabilities/desktop.json 必须授予 dialog:default 与 fs:allow-read-file，否则桌面文件选择被 ACL 拒绝"
    );
    assert!(
        !default.contains("dialog:") && !default.contains("fs:"),
        "dialog/fs 权限不能进 default.json：安卓没编译这两个插件"
    );
}

/// Cargo 依赖与 ACL 之外还必须在 lib.rs 注册插件，否则前端调 dialog/fs 直接失败。
/// 注册必须带 #[cfg(desktop)]，安卓壳不注册这两个插件。
#[test]
fn desktop_registers_dialog_and_fs_plugins() {
    let lib = include_str!("../src/lib.rs");
    let at = lib.find("fn run()").expect("lib.rs 缺 run()");
    let setup = &lib[at..];
    assert!(
        setup.contains("tauri_plugin_dialog::init()") && setup.contains("tauri_plugin_fs::init()"),
        "lib.rs 必须在桌面 setup 注册 dialog 与 fs 插件"
    );
    assert!(
        setup.contains("#[cfg(desktop)]"),
        "dialog/fs 注册必须带 #[cfg(desktop)]，安卓壳不编译这两个插件"
    );
}

/// 桌面本地页的品牌位直接用 App 图标，不再画占位字母 d。
#[test]
fn local_page_uses_app_icon_instead_of_letter_mark() {
    let html = include_str!("../../index.html");
    assert!(
        html.contains("src=\"/app-icon.png\""),
        "顶栏与空态必须引用 App 图标"
    );
    assert!(
        !html.contains("class=\"mark\" aria-hidden=\"true\">d<"),
        "顶栏不再画 d 字标"
    );
    assert!(
        !html.contains("class=\"session-mark\" aria-hidden=\"true\">d<"),
        "空态不再画 d 字标"
    );
}

/// 分屏 / 会话全览每格的注入底栏都要有退出键，点哪一格就退出整套布局并落到那格会话。
#[test]
fn grid_exit_button_is_wired_into_injected_bar() {
    let src = source().replace("\\\"", "\"");
    assert!(
        src.contains("id=\"__pocket_grid_exit\""),
        "底栏模板必须输出退出键"
    );
    assert!(
        src.contains("dshpocket://exit-grid?label="),
        "退出键走 on_navigation 已有协议口，不新增命令"
    );
    assert!(
        src.contains("\"exit-grid\" =>"),
        "on_navigation 必须拦下 exit-grid 并在 Rust 侧复核 label"
    );
    assert!(
        src.contains("pocketCurrentSession()"),
        "点击那一刻才取当前会话，不能注入时烘死"
    );
    assert!(
        src.contains("encodeURIComponent(sid)"),
        "会话 id 必须编码进协议查询串"
    );
    assert!(
        BAR_CSS.contains("html[data-pocket-split=\"1\"] #__pocket_bar .grid-exit")
            && BAR_CSS.contains("html[data-pocket-cell=\"1\"] #__pocket_bar .grid-exit"),
        "退出键只在分屏与全览两态显示"
    );
}

#[test]
fn grid_exit_target_resolves_clicked_cell() {
    let shared: Shared = Arc::new(Mutex::new(AppState::default()));
    let split_label = view_label("m1", "lan");
    let ov = OverviewCell {
        server_id: String::from("m2"),
        channel: String::from("wan"),
        session_id: String::from("s2"),
        title: String::from("t"),
    };
    let ov_label = overview_label("m2", "wan", "s2");
    {
        let mut st = shared.lock().unwrap();
        st.split.push(split_label.clone());
        st.overview.push(ov);
    }
    let st = shared.lock().unwrap();
    assert_eq!(
        resolve_grid_exit_target(&st, &split_label, Some("s1")),
        Some((String::from("m1"), String::from("lan"), String::from("s1"), String::new()))
    );
    assert_eq!(
        resolve_grid_exit_target(&st, &ov_label, Some("s3")),
        Some((String::from("m2"), String::from("wan"), String::from("s3"), String::new())),
        "格内换过会话时 URL 的 sid 优先"
    );
    assert_eq!(
        resolve_grid_exit_target(&st, &ov_label, Some("")),
        Some((String::from("m2"), String::from("wan"), String::from("s2"), String::new())),
        "全览格没带 sid 时回退该格注册的会话"
    );
    assert_eq!(
        resolve_grid_exit_target(&st, "pocket-unknown-lan", Some("s1")),
        None,
        "不在当前布局内的 label 不能触发退出"
    );
}

/// 安卓原生壳把注入的底栏整体隐藏了，就不能再给 body 留一条底部空白。
/// 这条空白原先是给 App 底栏让位的，底栏移到原生层之后页面底部只剩一条白带。
#[test]
fn native_shell_css_removes_injected_bar_reservation() {
    let src = include_str!("lib.rs");
    assert!(
        src.contains("body{padding-bottom:0!important}"),
        "原生壳里底栏已隐藏，body 不能再为它留底部空白"
    );
    assert!(
        src.contains("html{--pocket-bar-h:0px!important}"),
        "JS 会把 --pocket-bar-h 写成 inline 40px，要用 !important 压回 0"
    );
}

/// 取指定 cfg 分支下 NATIVE_SHELL_CSS 常量的源码段落。
fn native_shell_css_block(lib: &str, mobile: bool) -> &str {
    let needle = "const NATIVE_SHELL_CSS";
    let mut search = 0;
    while let Some(rel) = lib[search..].find(needle) {
        let pos = search + rel;
        let last_line = lib[..pos]
            .rsplit('\n')
            .find(|line| !line.trim().is_empty())
            .unwrap_or("");
        if (last_line.trim() == "#[cfg(mobile)]") == mobile {
            let rest = &lib[pos..];
            let end = rest.find("#[cfg(").unwrap_or(rest.len());
            return &rest[..end];
        }
        search = pos + needle.len();
    }
    panic!("找不到 cfg(mobile) 为 {mobile} 的 NATIVE_SHELL_CSS 定义");
}

/// DSH 网页给自带顶栏写了 margin-top:-7px：那条规则假设 App 顶栏在上方重叠 7px。
/// 安卓原生壳不注入桌面顶栏，负边距把网页顶栏拉出屏幕顶部（rectY=-7）。
/// NATIVE_SHELL_CSS 在移动端拼接，用同权重 !important 把负边距归零；顶栏照常显示，
/// 只抵消负边距，不隐藏顶栏。
#[test]
fn android_native_shell_css_neutralizes_dsh_header_negative_margin() {
    let rule: String = "body [data-mobile-nav=\"frame\"] [data-phase] header{margin-top:0!important}"
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    let block: String = native_shell_css_block(include_str!("lib.rs"), true)
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    assert!(
        block.contains(&rule),
        "安卓原生壳 CSS 必须抵消 DSH 网页顶栏的 -7px 负边距，当前 mobile 块为: {block}"
    );
}

/// 桌面壳仍注入桌面顶栏标题行，DSH 网页顶栏要继续按原规则让位。
/// cfg(not(mobile)) 下 NATIVE_SHELL_CSS 是空串，桌面端不能带这条抵消规则。
#[test]
fn desktop_native_shell_css_keeps_dsh_header_margin() {
    let block = native_shell_css_block(include_str!("lib.rs"), false);
    assert!(
        block.contains("const NATIVE_SHELL_CSS: &str = \"\";"),
        "桌面端 NATIVE_SHELL_CSS 必须为空串，当前为: {block}"
    );
    assert!(
        !block.contains("margin-top:0"),
        "桌面端不能抵消 DSH 网页顶栏负边距，当前为: {block}"
    );
}

/// 网页模式顶栏要跟着当前会话显示会话名，不能只停在电脑名。
/// 原生聊天页没开时仍按旧判据显示电脑名，首页不该挂着刚退回来的会话标题。
#[test]
fn android_top_bar_shows_session_title_in_web_mode() {
    let kt = include_str!("../android/native/NativeShell.kt");
    assert!(
        kt.contains("val inSession = chatView?.open == true || bootstrap.viewMode != \"native\""),
        "网页模式也算正在看会话，顶栏标题要取会话名"
    );
}

/// 抽屉底部要有一颗紧挨日夜键的网页/原生切换键：顶栏入口在网页模式会被遮住，
/// 抽屉是手机上唯一稳定的入口。模式权威在 Rust settings.json，抽屉只读 bootstrap
/// 画图标、点击仍走壳已有的 toggleViewMode，不另造一条切换路径。
#[test]
fn android_drawer_has_view_mode_toggle_next_to_theme() {
    let drawer = include_str!("../android/native/DrawerView.kt");
    assert!(
        drawer.contains("FootButton(activity, theme, GeneratedStrings.t(\"切换日夜主题\"))"),
        "抽屉底部仍要有日夜键，作为模式键的相邻锚点"
    );
    assert!(
        drawer.contains("FootButton(activity, mode, GeneratedStrings.t(\"切换网页/原生模式\"))")
            && drawer.contains("shell.toggleViewMode()"),
        "抽屉底部要有模式键，点击走壳已有的 toggleViewMode"
    );
    assert!(
        drawer.contains("modeGlyph?.setMode(shell.bootstrap.viewMode == \"native\")"),
        "图标要随 bootstrap.viewMode 校正，不能停在冷启动状态"
    );
    let glyphs = include_str!("../android/native/Glyphs.kt");
    assert!(
        glyphs.contains("class ViewMode("),
        "Glyphs 要有可翻面的网页/原生图标"
    );
    assert!(
        glyphs.contains("canvas.drawLine(10f * s, 19.5f * s, 14f * s, 19.5f * s, paint)"),
        "原生态要有 HOME 指示条，不能退回看不出含义的小圆点"
    );
    assert!(
        glyphs.contains("canvas.drawCircle(8.4f * s, 6.5f * s, 0.55f * s, dot)")
            && glyphs.contains("canvas.drawCircle(10.8f * s, 6.5f * s, 0.55f * s, dot)"),
        "网页态要有三枚标签点，和手机轮廓明显区分"
    );
}

/// 安卓顶栏不再显示网络延时与网速：网页模式没有 App 底栏，左侧这块纯属占位。
/// 模式切换仍走标题组，不能因为隐藏 meta 把入口一起藏掉。
#[test]
fn android_top_bar_never_shows_network_meta() {
    let kt = include_str!("../android/native/TopBarView.kt");
    assert!(
        !kt.contains("meta.visibility = if (bootstrap.viewMode == \"native\") View.GONE else View.VISIBLE"),
        "网页模式也不能显示顶栏网络延时块"
    );
    assert!(kt.contains("meta.visibility = View.GONE"), "顶栏 meta 必须恒隐藏");
    assert!(
        kt.contains("setOnClickListener { shell.toggleViewMode() }"),
        "标题组仍是切原生/网页的入口"
    );
}

// ---------- B0 代次基座：nav 身份变化才 bump，重连不 bump ----------

#[test]
fn view_gen_bumps_on_identity_change_only() {
    let shared: Shared = Arc::new(Mutex::new(AppState::default()));
    assert_eq!(view_gen_of(&shared), 0, "冷启动代次从 0 开始");
    set_nav_target(
        &shared,
        "m1".into(),
        "s1".into(),
        "w".into(),
        "lan".into(),
        0,
        "http://x".into(),
    );
    assert_eq!(view_gen_of(&shared), 1, "第一次写入身份要 bump");
    set_nav_target(
        &shared,
        "m1".into(),
        "s1".into(),
        "w".into(),
        "lan".into(),
        0,
        "http://x".into(),
    );
    assert_eq!(view_gen_of(&shared), 1, "同机同会话同线重连不 bump 代次");
    set_nav_target(
        &shared,
        "m1".into(),
        "s2".into(),
        "w".into(),
        "lan".into(),
        0,
        "http://x".into(),
    );
    assert_eq!(view_gen_of(&shared), 2, "换会话要 bump 代次");
}

// ---------- 更新清单地址：CI 构建不能把空串烘进 Rust ----------

/// CI checkout 里没有 app/.env（被 gitignore），workflow 只提供进程环境变量。
/// build.rs 不读它就会把空串烘进包，点检查更新只会说「没配更新服务器」。
#[test]
fn build_script_reads_update_url_from_process_env() {
    let src = include_str!("../build.rs");
    assert!(
        src.contains("std::env::var(\"VITE_UPDATE_URL\")"),
        "build.rs 必须读 VITE_UPDATE_URL 进程环境变量（CI 没有 app/.env）"
    );
    assert!(
        src.contains("resolve_update_url("),
        "地址解析必须走共享纯函数，让 cargo test --lib 钉住来源优先级"
    );
}

/// CI 的进程环境变量必须赢过本机 .env，否则 CI 仍可能拿不到地址。
#[test]
fn update_url_prefers_process_env_over_dotenv() {
    let got = build_env::resolve_update_url(
        Some("https://env.example/update.json"),
        Some("VITE_UPDATE_URL=https://file.example/update.json\n"),
    );
    assert_eq!(got, "https://env.example/update.json");
}

/// 本机没有设环境变量时回退 .env；带引号与空行都要吃掉。
#[test]
fn update_url_falls_back_to_dotenv_when_env_missing() {
    let dotenv = "# comment\n\nVITE_UPDATE_URL=\"https://file.example/update.json\"\n";
    assert_eq!(
        build_env::resolve_update_url(None, Some(dotenv)),
        "https://file.example/update.json"
    );
    assert_eq!(
        build_env::resolve_update_url(Some(""), Some(dotenv)),
        "https://file.example/update.json"
    );
}

/// 两个来源都没有时返回空串，让 build.rs 当场失败，而不是烘进坏包。
#[test]
fn update_url_is_empty_when_both_sources_missing() {
    assert_eq!(build_env::resolve_update_url(None, None), "");
    assert_eq!(build_env::resolve_update_url(Some("  "), Some("OTHER=1\n")), "");
}

/// 烘进 Rust 常量的地址必须是非空 https 链接，不能让坏包出门。
#[test]
fn baked_update_url_is_non_empty_https() {
    assert!(!crate::UPDATE_URL.is_empty(), "UPDATE_URL 不能是空串");
    assert!(
        crate::UPDATE_URL.starts_with("https://"),
        "UPDATE_URL 必须是 https 地址"
    );
}

/// 桌面专有 API 漏加 cfg(desktop) 会让 Android 交叉编译报 11 个错（2026-12-04）。
/// cargo check --target aarch64-linux-android 是真门禁，这里再钉住三处门控不丢。
#[test]
fn desktop_only_layout_apis_are_cfg_gated() {
    let src = include_str!("lib.rs");
    let cases = [
        (
            "fn report_stage_bounds",
            "/// 桌面本地壳的固定尺寸",
            "report_stage_bounds 的重排块",
        ),
        (
            "let handle = app.handle().clone();",
            "Ok(())",
            "setup 的窗口兜底线程",
        ),
        (
            ".on_page_load(|webview, payload|",
            "// 先补内建",
            "on_page_load 的重铺块",
        ),
    ];
    for (start, end, label) in cases {
        let from = src.find(start).unwrap_or_else(|| panic!("缺少 {label}"));
        let to = src[from..]
            .find(end)
            .map(|i| from + i)
            .unwrap_or(src.len());
        let block = &src[from..to];
        assert!(
            block.contains("#[cfg(desktop)]"),
            "{label} 必须有 #[cfg(desktop)]，否则 Android 交叉编译失败"
        );
    }
}

/// S1：统一出口的方法表必须覆盖现有 31 个 shell.* 方法。
/// 名单从 native_bridge::Method 的 route 分支抄来；少一个就是壳能力回退。
#[test]
fn shell_api_method_table_covers_all_shell_methods() {
    const NAMES: &[&str] = &[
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
    assert_eq!(NAMES.len(), 32, "方法表应为 32 项（含 shell.language），改名单时必须同步本用例");
    let table = shell_api::SHELL_METHODS;
    assert_eq!(table.len(), NAMES.len(), "统一方法表条目数不符");
    for name in NAMES {
        assert!(table.contains(name), "统一方法表缺少 {name}");
        assert!(
            crate::native_bridge::route(name).is_some(),
            "{name} 不在原生桥方法表里，统一表不能凭空多列"
        );
    }
}

/// S1：未知方法返回结构化 error，不能 panic。
#[test]
fn shell_dispatch_unknown_method_returns_structured_error() {
    let raw = shell_api::shell_dispatch("shell.nope", "{}");
    let value: serde_json::Value = serde_json::from_str(&raw)
        .unwrap_or_else(|_| panic!("统一入口必须回合法 JSON，实际：{raw}"));
    assert!(
        value["error"].as_str().map(|s| s.contains("shell.nope")).unwrap_or(false),
        "未知方法要在 error 里带方法名，实际：{raw}"
    );
    assert!(
        value["gen"].is_number() && value["identity"].is_object(),
        "统一信封必须带 gen/identity，实际：{raw}"
    );
}

/// S1：dispatch 的每条回包都带 gen/identity 信封。
#[test]
fn shell_dispatch_envelope_carries_gen_and_identity() {
    let raw = shell_api::shell_dispatch("shell.logWrite", r#"{"level":"info","message":""}"#);
    let value: serde_json::Value = serde_json::from_str(&raw).expect("回包必须是 JSON");
    assert!(value["gen"].is_number(), "回包必须带 gen，实际：{raw}");
    let identity = value["identity"].as_object().expect("回包必须带 identity 对象");
    assert!(identity.contains_key("serverId"), "identity 必须带 serverId");
    assert!(identity.contains_key("sessionId"), "identity 必须带 sessionId");
}

/// S1：桌面传输按统一 kind 扇出到 pocket:// 事件名。
#[test]
fn shell_desktop_event_names_map_unified_kinds() {
    let cases = [
        ("status", "pocket://status"),
        ("sessions", "pocket://sessions"),
        ("openProgress", "pocket://open-progress"),
        ("artifacts", "pocket://artifacts"),
        ("credits", "pocket://credits"),
    ];
    for (kind, event) in cases {
        assert_eq!(
            shell_api::desktop_event_name(kind),
            event,
            "统一 kind {kind} 的桌面事件名不符"
        );
    }
    assert_eq!(
        shell_api::desktop_event_name("nav"),
        "pocket://nav",
        "nav 是统一 kind，桌面已有 pocket://nav 别名"
    );
}

/// S2 红：生成物 shell_config.rs 必须被 lib.rs 声明，否则命名空间常量进不了编译。
#[test]
fn s2_shell_config_module_is_declared() {
    let src = include_str!("lib.rs");
    assert!(
        src.contains("mod shell_config;"),
        "lib.rs 必须声明 mod shell_config; 才能用生成物常量"
    );
}

/// S2 红：9 个共用能力的 Tauri 命令体必须转调统一入口。
/// 名单与 docs/方案/2026-12-05 §2.1 的真共用能力对齐；少一个就是两端实现继续分叉。
#[test]
fn s2_shared_commands_route_through_shell_dispatch() {
    let src = include_str!("lib.rs");
    let cases = [
        ("save_server", "shell.saveServer"),
        ("delete_server", "shell.deleteServer"),
        ("open_session", "shell.openSession"),
        ("open_external", "shell.openExternal"),
        ("live_counts", "shell.live"),
        ("set_lan_capable", "shell.setLanCapable"),
        ("set_polling_paused", "shell.setPollingPaused"),
        ("set_view_mode", "shell.viewMode"),
        ("status_all", "shell.status"),
    ];
    for (command, method) in cases {
        let marker = format!("fn {command}(");
        let start = src
            .find(&marker)
            .unwrap_or_else(|| panic!("找不到命令 {command}"));
        let body = top_level_body(src, &marker, &format!("命令 {command}"));
        assert!(
            body.contains("shell_api::shell_dispatch"),
            "{command} 必须转调 shell_api::shell_dispatch，不能直连 *_inner"
        );
        assert!(
            body.contains(method),
            "{command} 必须走统一方法 {method}，实际方法名不符"
        );
    }
}

/// S2 红：status_all 不能继续裸返 HashMap；统一载荷与兼容字段必须同时在回包里。
#[test]
fn s2_status_all_returns_unified_payload_with_compat_keys() {
    let src = include_str!("lib.rs");
    let body = top_level_body(src, "fn status_all(", "status_all 命令");
    assert!(
        body.contains("shell.status"),
        "status_all 必须走 shell.status 取统一 status_payload（含 servers[]）"
    );
    assert!(
        body.contains("merge_status_compat"),
        "status_all 必须调 merge_status_compat 补旧前端的 statusMap[id] 兼容键"
    );
    assert!(
        !body.lines().next().unwrap_or_default().contains("HashMap<String, LineStatus>"),
        "status_all 返回类型不能再是裸 HashMap"
    );
}

/// S2：saveServer / deleteServer 的数组回包要原样解出服务器列表。
#[test]
fn s2_shell_reply_parses_server_array() {
    let raw = r#"[{"id":"m1","name":"机器一","lanUrl":"","lanPin":"","wanUrl":"","wanPin":"","tailcatUrl":"","platform":""}]"#;
    let servers = ShellReply::parse(raw)
        .into_array()
        .expect("数组回包必须解出列表");
    assert_eq!(servers.len(), 1, "一台机器必须解成一项");
    assert_eq!(servers[0]["id"], "m1", "机器 id 必须在解包后保留");
}

/// S2：桌面专属命令必须保留 AppHandle 直连实现，并在注册处写明理由。
#[test]
fn s2_desktop_commands_keep_local_implementation() {
    let src = include_str!("lib.rs");
    assert!(
        src.contains("S2 命令分层（35 个）"),
        "invoke_handler 必须注明 35 个命令的分层口径"
    );
    let handler_start = src
        .find("invoke_handler(tauri::generate_handler![")
        .expect("必须有 invoke_handler");
    let handler = &src[handler_start..];
    let handler_end = handler.find("])").expect("handler 必须闭合");
    let handler = &handler[..handler_end];
    for command in [
        "probe_now",
        "connect",
        "split_all",
        "overview_resize",
        "report_stage_bounds",
        "set_drawer_open",
        "show_main",
        "app_version",
        "app_platform",
        "fetch_text",
        "notify_network_changed",
    ] {
        assert!(
            handler.contains(command),
            "桌面专属命令 {command} 必须在 generate_handler 注册"
        );
    }
}

/// S2：35 个注册命令名字不重不漏，分层改动不能悄悄少注册一个。
#[test]
fn s2_handler_registers_all_35_commands() {
    let src = include_str!("lib.rs");
    let start = src
        .find("invoke_handler(tauri::generate_handler![")
        .expect("必须有 invoke_handler");
    let block = &src[start..];
    let end = block.find("])").expect("handler 必须闭合");
    let block = &block[..end];
    let names: Vec<&str> = block
        .lines()
        .filter_map(|line| {
            let name = line.trim().trim_end_matches(',');
            if name.is_empty() || name.starts_with("//") || name.starts_with("invoke_handler") {
                None
            } else {
                Some(name)
            }
        })
        .collect();
    assert_eq!(names.len(), 37, "桌面注册命令数必须为 37（含 get_language / set_language），实际 {}", names.len());
    let mut unique = names.clone();
    unique.sort_unstable();
    unique.dedup();
    assert_eq!(unique.len(), names.len(), "注册命令不能重名");
}

/// S2：带信封的对象回包也要能解出数组，附加的 gen/identity 不能污染解包。
#[test]
fn s2_shell_reply_ignores_envelope_on_array() {
    let raw = r#"{"servers":[],"gen":7,"identity":{"serverId":"","sessionId":""}}"#;
    let reply = ShellReply::parse(raw);
    assert!(
        reply.into_array().is_err(),
        "对象回包不能被当成服务器列表，否则会把错误状态画成空列表"
    );
}

/// S2：error 字段必须优先转成命令 Err，不能被当成正常值。
#[test]
fn s2_shell_reply_error_takes_priority() {
    let raw = r#"{"error":"电脑不存在","capable":true,"gen":1,"identity":{}}"#;
    let reply = ShellReply::parse(raw);
    assert_eq!(reply.error().as_deref(), Some("电脑不存在"));
    assert!(
        reply.clone().into_array().is_err(),
        "错误回包不能解出数组"
    );
    assert!(
        reply.into_object().is_none(),
        "错误回包不能当作 live/session 载荷"
    );
}

/// S2：setLanCapable / setPollingPaused 的布尔字段要按统一键读出。
#[test]
fn s2_shell_reply_reads_bool_fields() {
    let lan = ShellReply::parse(r#"{"capable":false,"gen":1,"identity":{}}"#);
    assert!(!lan.bool_field("capable", true), "capable 必须读到 false");
    let paused = ShellReply::parse(r#"{"paused":true,"gen":1,"identity":{}}"#);
    assert!(paused.bool_field("paused", false), "paused 必须读到 true");
    let missing = ShellReply::parse(r#"{"gen":1,"identity":{}}"#);
    assert!(missing.bool_field("capable", true), "字段缺失要保留调用方的原值");
}

/// S2：viewMode 的 mode 字符串要回归一后的值。
#[test]
fn s2_shell_reply_reads_view_mode_string() {
    let raw = r#"{"mode":"native","url":"dshpocket://session","pageKind":"localApp","gen":1,"identity":{}}"#;
    assert_eq!(
        ShellReply::parse(raw).string_field("mode").expect("必须有 mode"),
        "native",
        "viewMode 必须读到归一后的模式"
    );
    let bad = r#"{"error":"写视图模式失败"}"#;
    assert!(
        ShellReply::parse(bad).string_field("mode").is_err(),
        "写失败必须回 Err，不能静默回退到 web"
    );
}

/// S2：live 读不到时回 None，不把「读不到」画成「0 个任务」。
#[test]
fn s2_shell_reply_live_returns_none_on_error() {
    let ok = ShellReply::parse(r#"{"todos":1,"agents":2,"gen":1,"identity":{}}"#);
    assert!(ok.into_object().is_some(), "有计数时必须回载荷");
    let err = ShellReply::parse(r#"{"error":"读取任务计数失败"}"#);
    assert!(err.into_object().is_none(), "读不到时必须回 None");
}

/// S2：status_payload 的统一字段与桌面兼容键必须同时在回包里。
#[test]
fn s2_merge_status_compat_keeps_both_shapes() {
    let payload = serde_json::json!({
        "servers": [{"id":"m1","online":true}],
        "lineRelay": null,
        "networkRev": 3,
        "lineRelayPort": 47821,
        "gen": 9,
        "identity": {"serverId":"","sessionId":""},
    });
    let mut legacy = HashMap::new();
    let mut ls = LineStatus::default();
    ls.reachable = true;
    ls.channel = "lan".to_string();
    legacy.insert("m1".to_string(), ls);
    let merged = merge_status_compat(payload.clone(), &legacy);
    assert!(
        merged["servers"].is_array(),
        "统一字段 servers[] 必须保留"
    );
    assert_eq!(merged["networkRev"], 3, "统一字段不能被兼容键覆盖");
    assert_eq!(
        merged["m1"]["channel"], "lan",
        "旧前端 statusMap[m1] 必须仍可直接索引"
    );
}

// ---------- 序号语义：view_gen 判身份，eventSeq 判每类事件的新旧 ----------

/// 连续两帧同一 view_gen 必须拿到两个不同的 eventSeq。
/// 旧实现只有 view_gen，Kotlin 的 seenGens 会把第二帧当重复帧丢掉。
#[test]
fn event_seq_advances_for_consecutive_frames_with_same_view_gen() {
    let gen = 7u64;
    let first = shell_api::next_event_seq("sessions");
    let second = shell_api::next_event_seq("sessions");
    assert_eq!(gen, 7, "身份代次在连续帧里保持不变（由导航权威决定）");
    assert!(
        second > first,
        "同一 gen 的连续两帧必须有递增 eventSeq，否则第二帧会被当作重复帧丢掉"
    );
    let other = shell_api::next_event_seq("status");
    assert!(
        other > 0,
        "每类事件各自有独立单调序号，status 从 1 起"
    );
}

/// 连续两帧 payload 在 gen 不变时 eventSeq 递增，消费方据此都能投进 Store。
#[test]
fn shell_emit_payload_carries_distinct_event_seq_at_same_gen() {
    let before = shell_api::bridge_gen_for_test() ;
    let mut first = serde_json::json!({ "v": 1 });
    let mut second = serde_json::json!({ "v": 2 });
    shell_api::enrich_payload_for_test("sessions", &mut first);
    shell_api::enrich_payload_for_test("sessions", &mut second);
    assert_eq!(first["gen"], before, "同一轮两帧的身份代次不变");
    assert_eq!(second["gen"], before, "同一轮两帧的身份代次不变");
    let s1 = first["eventSeq"].as_u64().expect("payload 必带 eventSeq");
    let s2 = second["eventSeq"].as_u64().expect("payload 必带 eventSeq");
    assert!(s2 > s1, "同一 gen 的连续两帧 eventSeq 必须递增，否则第二帧被丢");
}

// ---------- 事件出口收敛：统一 kind → 桌面别名，lib.rs 只走 shell_emit ----------

/// lib.rs 不得再直接调用 app.emit 或 push_event。注释与字符串允许出现这些名字。
#[test]
fn lib_rs_has_no_bare_emit_or_push_event_calls() {
    let src = include_str!("lib.rs");
    let mut violations = Vec::new();
    for (line_no, line) in src.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.starts_with("//") || trimmed.starts_with("*") {
            continue;
        }
        let code = match trimmed.split_once("//") {
            Some((before, _)) => before,
            None => trimmed,
        };
        if code.contains("app.emit(") || code.contains("push_event(") {
            violations.push((line_no + 1, line.to_string()));
        }
    }
    assert!(violations.is_empty(), "lib.rs 发现裸事件出口：{violations:?}");
}

/// 每个统一 kind 必须有桌面事件别名；pocket://progress 仅保留旧名兼容。
#[test]
fn shell_desktop_event_aliases_cover_every_unified_kind() {
    let cases = [
        ("status", "pocket://status"),
        ("sessions", "pocket://sessions"),
        ("sessionsPatch", "pocket://sessionsPatch"),
        ("openProgress", "pocket://open-progress"),
        ("artifacts", "pocket://artifacts"),
        ("credits", "pocket://credits"),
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
    for (kind, alias) in cases {
        assert_eq!(shell_api::desktop_event_name(kind), alias, "kind {kind} 缺桌面别名 {alias}");
    }
}

/// shell_emit 只构造一份加信封的 payload，桌面 emit 与 Android sink 都收它。
#[test]
fn shell_emit_enriches_payload_identically_for_both_transports() {
    assert!(
        include_str!("shell_api.rs").contains("obj.insert(\"gen\""),
        "源码必须出现 gen 信封插入（自检断言）"
    );
    let src = include_str!("shell_api.rs");
    let body = top_level_body(src, "pub fn shell_emit(", "shell_emit 出口");
    assert!(
        body.contains("push_android_sink(kind, &enriched)"),
        "Android 扇出必须使用加信封后的 enriched payload"
    );
    assert!(
        body.contains("app.emit(desktop_event_name(kind), enriched.clone())"),
        "桌面扇出必须使用同一份 enriched payload 与桌面别名"
    );
    assert!(
        body.contains("\"gen\".into()") && body.contains("\"identity\".into()"),
        "统一出口必须在扇出前加 gen/identity 信封"
    );
    assert!(
        body.contains("\"eventSeq\".into()"),
        "同一份 enriched payload 必须带 eventSeq，桌面与 Android 才拿到相同序号"
    );
}

/// 点链接闪退的回归守卫：`shell.openExternal` 的分发分支不得再回调 `crate::open_external`。
///
/// 两者曾互相调用：native_bridge 的 OpenExternal 分支调 `crate::open_external`，
/// 而那条 Tauri 命令体又调 `shell_dispatch("shell.openExternal")`，环上没有出口。
/// 发布档 `panic = "abort"`，栈溢出直接杀进程，表现为点任何链接都闪退、连提示都没有。
/// 判据：分发分支只调内部实现 `open_external_inner`，不碰命令名。
#[test]
fn open_external_dispatch_does_not_recurse_into_the_command() {
    let bridge = include_str!("native_bridge.rs");
    let start = bridge
        .find("Method::OpenExternal =>")
        .expect("native_bridge.rs 必须有 Method::OpenExternal 分支");
    let tail = &bridge[start..];
    let end = tail
        .find("Method::FetchFile =>")
        .expect("OpenExternal 分支后面必须接 FetchFile 分支");
    let arm = &tail[..end];
    assert!(
        !arm.contains("crate::open_external("),
        "OpenExternal 分支不许调 crate::open_external：那条命令体又转回 shell_dispatch，会无限递归"
    );
    assert!(
        arm.contains("open_external_inner"),
        "OpenExternal 分支必须调内部实现 open_external_inner"
    );

    // 内部实现必须真的落到 opener 上，否则「不递归」是靠什么都不做换来的。
    let lib = include_str!("lib.rs");
    let body = top_level_body(lib, "fn open_external_inner(", "open_external_inner 实现");
    assert!(
        body.contains("open_url"),
        "open_external_inner 必须调 opener 的 open_url"
    );
}

/// 归档与新建会话是用户动作：写宿主成功后必须主动重算并推 sessions 事件，
/// 不能只靠 SSE 信号或 30 秒兜底。否则写成功到抽屉刷新之间会有一段说不清的延迟。
#[test]
fn native_write_actions_recompute_sessions_without_throttle() {
    let bridge = include_str!("native_bridge.rs");

    let archive_start = bridge
        .find("Method::Archive =>")
        .expect("native_bridge.rs 必须有 Method::Archive 分支");
    let archive_end = bridge
        .find("Method::SaveServer =>")
        .expect("Archive 分支后面必须接 SaveServer 分支");
    let archive_arm = &bridge[archive_start..archive_end];
    assert!(
        archive_arm.contains("recompute_sessions_now"),
        "Method::Archive 成功后必须主动重算 sessions，不能等 SSE 或兜底轮询"
    );

    let new_start = bridge
        .find("Method::NewSession =>")
        .expect("native_bridge.rs 必须有 Method::NewSession 分支");
    let new_end = bridge
        .find("Method::OpenExternal =>")
        .expect("NewSession 分支后面必须接 OpenExternal 分支");
    let new_arm = &bridge[new_start..new_end];
    assert!(
        new_arm.contains("recompute_sessions_now"),
        "Method::NewSession 成功后必须主动重算 sessions"
    );

    let lib = include_str!("lib.rs");
    assert!(
        lib.contains("pub(crate) fn recompute_sessions("),
        "recompute_sessions 必须 pub(crate)，供 native_bridge 写操作后主动重算"
    );
}

// ---------- 启动时网络配置自愈：中转通才回写内网地址 ----------

/// 只在中转线路可达且新内网地址非空、与旧地址不同时返回新地址。
/// 中转不通时不回写：此时拿不到电脑当前的真实配置，不能猜。
#[test]
fn startup_lan_sync_only_uses_relay_when_reachable() {
    let mut st = LineStatus::default();
    st.wan_ok = false;
    assert_eq!(
        startup_lan_sync_new_url("http://192.168.1.5:3081", "http://192.168.1.88:3081", &st),
        None,
        "中转不通时不按新地址回写，避免猜错内网 IP"
    );
    st.wan_ok = true;
    assert_eq!(
        startup_lan_sync_new_url("http://192.168.1.5:3081", "http://192.168.1.88:3081", &st),
        Some("http://192.168.1.88:3081".to_string()),
        "中转通且新 IP 不同，应回写新地址"
    );
    assert_eq!(
        startup_lan_sync_new_url("http://192.168.1.5:3081", "http://192.168.1.5:3081", &st),
        None,
        "地址未变时不写回，避免无意义通知"
    );
    assert_eq!(
        startup_lan_sync_new_url("http://192.168.1.5:3081", "", &st),
        None,
        "插件没算出内网地址时不写回空串"
    );
}

/// 启动同步必须在 setup 里挂一次，且只认中转（wan_ok）可达。
/// 适配器按 PIN 调插件的只读端点，鉴权沿用统一 authCheck，不新增免认证入口。
#[test]
fn startup_lan_sync_wired_in_setup_with_relay_gate() {
    let lib = include_str!("lib.rs");
    let setup = lib
        .find(".setup({")
        .expect("App 必须有第二个 setup 块承载启动任务");
    let tail = &lib[setup..setup + 6000];
    assert!(
        tail.contains("spawn_startup_lan_config_sync"),
        "setup 必须挂一次启动时的内网配置同步"
    );
    let sync = lib
        .find("fn spawn_startup_lan_config_sync(")
        .expect("必须有独立的启动同步函数");
    let sync_tail = &lib[sync..sync + 5000];
    assert!(
        sync_tail.contains("startup_lan_sync_on_wan_up"),
        "启动同步必须复用共用入口，避免与跃变触发两处口径漂移"
    );
    // gate 与端点请求都抽到了共用入口，验调用链而不是函数体内联。
    let shared_fn = lib
        .find("fn startup_lan_sync_on_wan_up(")
        .expect("必须有共用同步入口");
    let shared_tail = &lib[shared_fn..shared_fn + 2000];
    assert!(
        shared_tail.contains("wan_ok") && shared_tail.contains("fetch_lan_url_via_relay"),
        "共用入口必须按中转可达判定并经只读配置端点请求插件"
    );
    assert!(
        lib.contains("token={}"),
        "同步请求必须带 PIN，走既有认证边界"
    );
}

/// 真机 2026-12-09 复现：冷启动 1.2s 时 wan_ok 未就绪，单次同步永久错过，
/// 地址簿 lanUrl 过时导致「拉会话失败 超时」持续刷屏。
/// 修法选 B：探活回写里 wan_ok 首次由假变真时触发一次同步，不重试轮询。
#[test]
fn startup_lan_sync_triggers_on_wan_ok_first_up() {
    let lib = include_str!("lib.rs");
    assert!(
        lib.contains("wan_first_up_after_probes"),
        "必须有 wan_ok 首次变真的跃变判定函数，供事件驱动触发同步"
    );
    assert!(
        lib.contains("startup_lan_sync_on_wan_up"),
        "轮询写回后必须调用跃变触发函数，wan_ok 首次可达即同步内网地址"
    );
    // 单次延迟同步还在，但不再只靠它：跃变触发是主路径。
    let sync = lib
        .find("fn spawn_startup_lan_config_sync(")
        .expect("启动同步函数仍在");
    let tail = &lib[sync..sync + 6000];
    assert!(
        tail.contains("startup_lan_sync_on_wan_up"),
        "同步函数必须提供可被跃变复用的入口"
    );
}

// ---------- i18n：语言偏好归一 + 五语文案 + 命令注册（先红后绿） ----------

#[test]
fn settings_defaults_language_to_zh() {
    let s: Settings = serde_json::from_str(r#"{}"#).unwrap();
    assert_eq!(s.language, "zh", "老配置没有 language 字段时回落简体中文");
}

#[test]
fn normalize_language_accepts_only_supported_codes() {
    assert_eq!(normalize_language("zh"), "zh");
    assert_eq!(normalize_language("en"), "en");
    assert_eq!(normalize_language("ja"), "ja");
    assert_eq!(normalize_language("ko"), "ko");
    assert_eq!(normalize_language("ru"), "ru");
    assert_eq!(normalize_language(""), "zh", "空值回落中文");
    assert_eq!(normalize_language("EN"), "zh", "大小写不合法，回落中文");
    assert_eq!(normalize_language("fr"), "fr", "法语现已支持");
    assert_eq!(normalize_language("xx"), "zh", "不支持的语言回落中文");
}

#[test]
fn settings_normalize_language_field() {
    let mut s: Settings = serde_json::from_str(r#"{"language":"xx"}"#).unwrap();
    s.normalize();
    assert_eq!(s.language, "zh", "磁盘上的脏 language 归一为中文");
    let mut s: Settings = serde_json::from_str(r#"{"language":"ko"}"#).unwrap();
    s.normalize();
    assert_eq!(s.language, "ko", "合法 language 保留");
}

#[test]
fn generated_i18n_from_system_lang_maps_locales() {
    assert_eq!(generated::i18n::from_system_lang("en-US"), Some("en".to_string()));
    assert_eq!(generated::i18n::from_system_lang("ja_JP"), Some("ja".to_string()));
    assert_eq!(generated::i18n::from_system_lang("ko-KR"), Some("ko".to_string()));
    assert_eq!(generated::i18n::from_system_lang("ru-RU"), Some("ru".to_string()));
    assert_eq!(generated::i18n::from_system_lang("zh-Hans"), Some("zh".to_string()));
    assert_eq!(generated::i18n::from_system_lang("fr-FR"), Some("fr".to_string()));
    assert_eq!(generated::i18n::from_system_lang("xx-XX"), None, "不支持的系统语言返回 None");
}

#[test]
fn language_commands_are_registered_in_tauri_handler() {
    let lib = include_str!("lib.rs");
    let handler = lib
        .find("tauri::generate_handler![")
        .expect("必须有 tauri 命令注册表");
    let tail = &lib[handler..handler + 2000];
    assert!(tail.contains("get_language"), "get_language 必须注册");
    assert!(tail.contains("set_language"), "set_language 必须注册");
}

/// 语言是进程级全局状态，不能在并行测试里切换。这里静态核对五语目录都由
/// 生成器产出且含关键文案，运行时行为由 generated 的新鲜度守卫与真机覆盖。
#[test]
fn generated_i18n_catalog_covers_all_languages() {
    let src = include_str!("generated/i18n.rs");
    assert!(src.contains(r#"pub const LANGS: &[&str] = &["zh", "en", "ja", "ko", "ru", "hi", "es", "fr", "ar", "bn", "pt", "ur", "id", "de", "tr"]"#));
    for key in ["fn catalog_zh()", "fn catalog_en()", "fn catalog_ja()", "fn catalog_ko()", "fn catalog_ru()", "fn catalog_hi()", "fn catalog_es()", "fn catalog_fr()", "fn catalog_ar()", "fn catalog_bn()", "fn catalog_pt()", "fn catalog_ur()", "fn catalog_id()", "fn catalog_de()", "fn catalog_tr()"] {
        assert!(src.contains(key), "缺少 {key}");
    }
    assert!(src.contains(r#"m.insert("内网", "LAN")"#), "英文目录要有线路文案");
    assert!(src.contains(r#"m.insert("内网", "내부망")"#), "韩文目录要有线路文案");
    assert!(src.contains("unwrap_or(key).to_string()"), "缺 key 必须回退源串");
}

/// i18n 守卫：用户可见中文必须经 generated::i18n::t，远程页文案也要能注入译文表。
#[test]
fn rust_user_visible_strings_go_through_i18n() {
    let lib = include_str!("lib.rs");
    let line = include_str!("line.rs");
    let bridge = include_str!("native_bridge.rs");
    let cases = [
        (lib, "Err(\"电脑不存在\""),
        (lib, "format!(\"没有配置目录"),
        (lib, "format!(\"超时（{}"),
        (lib, "report_open_progress(&app, \"probe\", \"探测线路"),
        (lib, "title=\"工作区\" aria-label=\"工作区\""),
        (line, "LineId::Lan => \"内\".to_string()"),
        (bridge, "format!(\"路径不可用"),
        (bridge, "json!({ \"error\": format!(\"参数不是合法的一台电脑"),
        (bridge, "json!({ \"error\": \"读取任务计数失败\""),
    ];
    for (src, banned) in cases {
        assert!(!src.contains(banned), "用户可见中文未走 i18n: {banned}");
    }
    for needle in [
        "generated::i18n::t(\"电脑不存在\"",
        "generated::i18n::t(\"超时（{ms}ms 没响应）\"",
        "pub fn lan_no_wifi_note() -> String",
        "const REMOTE_I18N_KEYS: &[&str]",
        "window.__pocketT = function (key)",
    ] {
        assert!(lib.contains(needle), "i18n 接入缺失: {needle}");
    }
    assert!(line.contains("generated::i18n::t(key, &[])"), "线路名必须走 i18n");
    assert!(bridge.contains("crate::generated::i18n::t(\"读取任务计数失败\""), "桥错误必须走 i18n");
}

/// SSE 只把 patch 帧当状态。心跳与 retry 不得唤醒全量重算，signal 保留给旧插件。
#[test]
fn sessions_patch_frames_ignore_ping_retry_and_keep_signal() {
    let mut buf = String::new();
    let frames = parse_sessions_frames(
        &mut buf,
        "retry: 3000\n\n: ping\n\nevent: signal\ndata: {}\n\nevent: patch\ndata: {\"rev\":3,\"op\":\"upsert\",\"workspaceId\":\"ws1\",\"id\":\"sess-a\",\"row\":{\"running\":true}}\n\n",
    );
    assert_eq!(frames.len(), 2, "只应解析 signal 与 patch 两帧：{frames:?}");
    assert!(matches!(frames[0], SessionsFrame::Signal));
    assert!(matches!(frames[1], SessionsFrame::Patch { rev: 3, .. }));
}

/// 半帧跨两次 read 也要拼成一条，不能丢 patch。
#[test]
fn sessions_patch_frames_survive_split_read() {
    let mut buf = String::new();
    let head = "event: patch\ndata: {\"rev\":7,\"op\":\"upsert\",\"workspaceId\":\"ws1\",";
    let tail = "\"id\":\"sess-a\",\"row\":{\"running\":false}}\n\n";
    assert!(parse_sessions_frames(&mut buf, head).is_empty(), "半帧不能当帧发出");
    let frames = parse_sessions_frames(&mut buf, tail);
    assert!(matches!(frames.as_slice(), [SessionsFrame::Patch { rev: 7, .. }]), "跨包帧应拼齐：{frames:?}");
}

/// patch 只改目标会话行，其它机器 / 工作区 / 会话逐字段不动。
#[test]
fn apply_session_patch_upserts_one_session_only() {
    let mut snap = sessions_fixture();
    let patch = SessionsPatch {
        server_id: "s1".into(),
        workspace_id: "ws1".into(),
        session_id: "sess-a".into(),
        rev: 2,
        op: "upsert".into(),
        row: serde_json::json!({ "id": "sess-a", "running": false, "displayTitle": "跑完了" }),
    };
    assert!(apply_sessions_patch_to_snapshot(&mut snap, &patch));
    let servers = snap["servers"].as_array().expect("servers 必须是数组");
    let rows = servers[0]["workspaces"][0]["sessions"].as_array().expect("sessions 必须是数组");
    assert_eq!(rows[0]["running"], serde_json::json!(false), "patch 行必须替换旧行");
    assert_eq!(rows[0]["displayTitle"], serde_json::json!("跑完了"));
    assert_eq!(rows[1], sessions_fixture()["servers"][0]["workspaces"][0]["sessions"][1], "同工作区其它会话不能动");
    assert_eq!(servers[0]["workspaces"][1], sessions_fixture()["servers"][0]["workspaces"][1], "其它工作区不能动");
    assert_eq!(servers[1], sessions_fixture()["servers"][1], "其它机器不能动");
}

/// 同 rev 重放与更旧 rev 都不得回退快照。
#[test]
fn sessions_patch_rejects_stale_rev() {
    assert!(!should_accept_sessions_rev(5, 5), "同 rev 重放要丢");
    assert!(!should_accept_sessions_rev(5, 4), "更旧 rev 要丢");
    assert!(should_accept_sessions_rev(5, 6), "更新的 rev 要收");
}

/// 新建回包补推的行必须直接可进进行中，不靠 Kotlin 臆造。
#[test]
fn new_session_patch_row_is_immediately_running() {
    let patch = new_session_patch_row("sess-new", "ws1", "workspace-title", 1234);
    assert_eq!(patch.session_id, "sess-new");
    assert_eq!(patch.workspace_id, "ws1");
    assert_eq!(patch.op, "upsert");
    assert_eq!(patch.row["running"], serde_json::json!(true), "新会话要直接标记进行中");
    assert_eq!(patch.row["blank"], serde_json::json!(false), "不能是 blank，否则进行中判定会过滤掉");
    assert_eq!(patch.row["title"], serde_json::json!("workspace-title"));
    assert_eq!(patch.row["turnAt"], serde_json::json!(1234));
}

/// Orca 调度补丁必须原样保留 readOnly/orchestrated 字段，并落到独立虚拟分组。
#[test]
fn sessions_patch_preserves_orca_readonly_and_virtual_group() {
    let mut snap = sessions_fixture();
    let patch = SessionsPatch {
        server_id: "s1".to_string(),
        workspace_id: "__orca_orchestrated__".to_string(),
        session_id: "916ba811-27f5-4892-8713-a4a5217e3f76".to_string(),
        rev: 9,
        op: "upsert".to_string(),
        row: serde_json::json!({
            "id": "916ba811-27f5-4892-8713-a4a5217e3f76",
            "title": "只读核查 B06/B11 测试约束",
            "displayTitle": "只读核查 B06/B11 测试约束",
            "untitled": false,
            "running": true,
            "blank": false,
            "updatedAt": 1234,
            "readOnly": true,
            "orchestrated": true,
            "model": { "provider": "workbuddy", "model": "deepseek-v4.1-flash", "brand": "deepseek" }
        }),
    };
    assert!(apply_sessions_patch_to_snapshot(&mut snap, &patch));
    let workspaces = snap["servers"][0]["workspaces"].as_array().expect("workspaces 必须是数组");
    let orca = workspaces.iter().find(|w| w["id"] == serde_json::json!("__orca_orchestrated__"))
        .expect("虚拟 Orca 分组必须被补丁创建");
    assert_eq!(orca["sessions"][0]["readOnly"], serde_json::json!(true), "readOnly 必须透传给 Kotlin");
    assert_eq!(orca["sessions"][0]["orchestrated"], serde_json::json!(true));
    assert_eq!(orca["sessions"][0]["running"], serde_json::json!(true));
    assert_eq!(orca["sessions"][0]["title"], serde_json::json!("只读核查 B06/B11 测试约束"));
    assert_eq!(workspaces.len(), 3, "不能把 Orca 会话塞进普通工作区");
}

/// 新建会话的即时 patch 从 new_session_inner 发，JNI 分支只负责回包。
#[test]
fn new_session_patch_emitted_from_inner_not_bridge() {
    let lib = include_str!("lib.rs");
    let body = top_level_body(lib, "pub(crate) fn new_session_inner(", "new_session_inner");
    assert!(
        body.contains("emit_sessions_patch"),
        "原生新建成功后必须由 Rust 权威补推 patch"
    );
    let bridge = include_str!("native_bridge.rs");
    let arm_start = bridge.find("Method::NewSession =>").expect("必须有 NewSession 分支");
    let arm_end = bridge.find("Method::OpenExternal =>").expect("NewSession 后面必须是 OpenExternal");
    assert!(
        !bridge[arm_start..arm_end].contains("emit_sessions_patch"),
        "JNI 分支只回包，不在此处另发 patch"
    );
}

/// 快照还没拉到这台机器时，补丁也要能落地，不能白丢一次用户动作。
#[test]
fn sessions_patch_creates_server_entry_when_missing() {
    let mut snap = serde_json::json!({ "at": 1, "servers": [] });
    assert!(ensure_sessions_patch_server(&mut snap, "s9", "新电脑"));
    let server = &snap["servers"][0];
    assert_eq!(server["id"], serde_json::json!("s9"));
    assert_eq!(server["name"], serde_json::json!("新电脑"));
    assert!(server["workspaces"].is_array());
    assert!(!ensure_sessions_patch_server(&mut snap, "s9", "新电脑"), "已有机器不要重复建");
}

// ---- App 内 loopback HTTP debug 服务（B 方案，token 必填）----

fn debug_request(method: &str, target: &str, headers: &str, body: &str) -> String {
    let mut req = format!("{method} {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n");
    if !headers.is_empty() {
        req.push_str(headers);
        if !headers.ends_with("\r\n") {
            req.push_str("\r\n");
        }
    }
    if !body.is_empty() {
        req.push_str(&format!("Content-Length: {}\r\n", body.len()));
    }
    req.push_str("\r\n");
    req.push_str(body);
    req
}

fn debug_log_dir() -> std::path::PathBuf {
    std::env::temp_dir().join("dsh-debug-http-test")
}

#[test]
fn debug_http_rejects_request_without_token() {
    let req = debug_request("GET", "/snapshot", "", "");
    let (status, _) = crate::debug_http::handle_request(&req, "s3cr3t", &debug_log_dir());
    assert_eq!(status, 401, "无 token 的请求一律 401");
}

#[test]
fn debug_http_rejects_wrong_token() {
    let req = debug_request("GET", "/snapshot?token=wrong", "", "");
    let (status, _) = crate::debug_http::handle_request(&req, "s3cr3t", &debug_log_dir());
    assert_eq!(status, 401, "token 不匹配等同无 token");
}

#[test]
fn debug_http_accepts_token_in_query() {
    let req = debug_request("GET", "/snapshot?token=s3cr3t", "", "");
    let (status, _) = crate::debug_http::handle_request(&req, "s3cr3t", &debug_log_dir());
    assert_eq!(status, 200, "?token= 命中应当放行");
}

#[test]
fn debug_http_accepts_bearer_token() {
    let req = debug_request("GET", "/snapshot", "Authorization: Bearer s3cr3t\r\n", "");
    let (status, _) = crate::debug_http::handle_request(&req, "s3cr3t", &debug_log_dir());
    assert_eq!(status, 200, "Authorization: Bearer 命中应当放行");
}

#[test]
fn debug_http_rejects_command_outside_whitelist() {
    let body = r#"{"cmd":"shell.deleteServer","params":{"id":"s1"}}"#;
    let req = debug_request("POST", "/invoke?token=s3cr3t", "Content-Type: application/json\r\n", body);
    let (status, resp) = crate::debug_http::handle_request(&req, "s3cr3t", &debug_log_dir());
    assert_eq!(status, 403, "白名单外的业务命令必须拒绝，不能落到 shell_dispatch");
    assert!(resp.contains("not allowed"), "拒绝回包要写明原因：{resp}");
}

#[test]
fn debug_http_ui_action_mapping_is_explicit() {
    use crate::debug_http::DebugUiAction;
    assert_eq!(crate::debug_http::map_ui_action("ui.openLeftDrawer"), Some(DebugUiAction::OpenLeftDrawer));
    assert_eq!(crate::debug_http::map_ui_action("ui.openRightDrawer"), Some(DebugUiAction::OpenRightDrawer));
    assert_eq!(crate::debug_http::map_ui_action("ui.openSettings"), Some(DebugUiAction::OpenSettings));
    assert_eq!(crate::debug_http::map_ui_action("ui.openFloating"), Some(DebugUiAction::OpenFloating));
    assert_eq!(crate::debug_http::map_ui_action("shell.status"), None, "业务命令不是 UI 动作");
    assert_eq!(crate::debug_http::map_ui_action("ui.unknown"), None, "未知 UI 动作必须拒绝");
}

#[test]
fn debug_http_classifies_business_command_for_shell_dispatch() {
    use crate::debug_http::DebugCommand;
    for cmd in crate::debug_http::BUSINESS_COMMANDS {
        match crate::debug_http::classify_command(cmd) {
            Some(DebugCommand::Business(got)) => assert_eq!(got, *cmd),
            other => panic!("{cmd} 应归 Business 交给 shell_dispatch，实得 {other:?}"),
        }
    }
    assert!(crate::debug_http::classify_command("shell.deleteServer").is_none());
    assert!(
        crate::debug_http::classify_command("shell.saveServer").is_some(),
        "debug 通道必须能改地址簿，才能在模拟器验 LAN 路径"
    );
    assert!(
        crate::debug_http::classify_command("shell.setLanCapable").is_some(),
        "debug 通道必须能报告 LAN 能力，才能让模拟器回到内网路径"
    );
}

#[test]
fn debug_http_routes_business_commands_through_shell_dispatch() {
    let src = include_str!("debug_http.rs");
    assert!(src.contains("shell_api::shell_dispatch"), "业务命令必须复用统一入口");
    assert!(!src.contains("dispatch_inner"), "debug 服务不许另写业务分发");
}

#[test]
fn debug_http_snapshot_summary_shape() {
    let sessions = r#"{"at":1,"pending":false,"servers":[{"id":"s1","name":"M1","workspaces":[{"id":"w1","sessions":[{"id":"a","running":true},{"id":"b","running":false}]}]}]}"#;
    let status = r#"{"servers":[{"id":"s1","online":true,"channel":"lan","lanOk":true,"wanOk":false}],"networkRev":3,"lineRelayPort":1234}"#;
    let out = crate::debug_http::snapshot_summary(sessions, status);
    assert_eq!(out["snapshot"]["totalSessions"], 2, "摘要要数出全部会话");
    assert_eq!(out["snapshot"]["runningSessions"], 1, "摘要要数出进行中会话");
    assert_eq!(out["snapshot"]["servers"][0]["id"], "s1");
    assert_eq!(out["status"]["online"], 1, "status 摘要要数出在线机器");
    assert_eq!(out["status"]["servers"][0]["channel"], "lan");
    assert_eq!(out["status"]["networkRev"], 3);
}

#[test]
fn debug_http_binds_loopback_only() {
    assert_eq!(crate::debug_http::LOOPBACK_HOST, "127.0.0.1", "禁止绑定 0.0.0.0");
    let server = crate::debug_http::DebugServer::start(debug_log_dir()).expect("loopback 绑定应当成功");
    let addr = server.bound_addr();
    assert!(addr.ip().is_loopback(), "实际监听地址必须是 loopback：{addr}");
    assert!(std::net::TcpStream::connect(addr).is_ok(), "本机应能连上 debug 端口");
}

#[test]
fn debug_http_endpoint_event_carries_port_and_token() {
    let server = crate::debug_http::DebugServer::start(debug_log_dir()).expect("loopback 绑定应当成功");
    let payload = server.endpoint_payload();
    assert_eq!(payload["scope"], "channel", "启动事件要标明 scope=channel");
    assert_eq!(payload["port"].as_u64(), Some(server.port() as u64));
    assert_eq!(payload["token"].as_str(), Some(server.token()));
}

#[test]
fn debug_http_ui_event_payload_carries_scope_and_action() {
    let payload = crate::debug_http::ui_action_payload("ui.openFloating");
    assert_eq!(payload["scope"], "ui");
    assert_eq!(payload["action"], "ui.openFloating");
}

#[test]
fn debug_http_logs_requires_token() {
    let req = debug_request("GET", "/logs", "", "");
    let (status, _) = crate::debug_http::handle_request(&req, "s3cr3t", &debug_log_dir());
    assert_eq!(status, 401, "日志端点同样必须 token");
}

#[test]
fn debug_http_logs_returns_recent_lines() {
    let dir = std::env::temp_dir().join(format!("dsh-debug-logs-{}", std::process::id()));
    std::fs::create_dir_all(&dir).expect("建测试日志目录");
    let path = dir.join("pocket-log.txt");
    std::fs::write(&path, "line-1\nline-2\nline-3\nline-4\n").expect("写测试日志");
    let req = debug_request("GET", "/logs?token=s3cr3t&lines=2", "", "");
    let (status, body) = crate::debug_http::handle_request(&req, "s3cr3t", &dir);
    assert_eq!(status, 200, "带 token 的日志读取应当放行");
    let out: serde_json::Value = serde_json::from_str(&body).expect("日志回包是 JSON");
    assert_eq!(out["count"], 2);
    assert_eq!(out["lines"][0], "line-3");
    assert_eq!(out["lines"][1], "line-4");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn debug_http_close_stops_server() {
    let server = crate::debug_http::DebugServer::start(debug_log_dir()).expect("loopback 绑定应当成功");
    assert!(!server.is_closed());
    server.close();
    assert!(server.is_closed(), "用后即关：close 后必须停止接受连接");
    server.close();
    assert!(server.is_closed(), "重复 close 必须幂等");
}

#[test]
fn debug_http_read_command_maps_to_read_event() {
    use crate::debug_http::DebugCommand;
    assert!(crate::debug_http::READ_COMMANDS.contains(&"debug.uiState"));
    match crate::debug_http::classify_command("debug.uiState") {
        Some(DebugCommand::Read(cmd)) => assert_eq!(cmd, "debug.uiState"),
        other => panic!("debug.uiState 应归 Read，由 debug 事件回读，实得 {other:?}"),
    }
    assert!(crate::debug_http::classify_command("debug.notACommand").is_none());
}

#[test]
fn debug_http_read_event_payload_shape() {
    let payload = crate::debug_http::read_request_payload("debug.uiState", "r-42");
    assert_eq!(payload["scope"], "read");
    assert_eq!(payload["requestId"], "r-42");
    assert!(payload.get("cmd").is_none(), "read 请求帧只带 scope 与 requestId");
}

#[test]
fn debug_http_read_command_ack_carries_request_id() {
    let body = r#"{"cmd":"debug.uiState","params":{"requestId":"r-9"}}"#;
    let req = debug_request(
        "POST",
        "/invoke?token=s3cr3t",
        "Content-Type: application/json\r\n",
        body,
    );
    let (status, resp) = crate::debug_http::handle_request(&req, "s3cr3t", &debug_log_dir());
    assert_eq!(status, 200);
    let out: serde_json::Value = serde_json::from_str(&resp).expect("回包是 JSON");
    assert_eq!(out["requestId"], "r-9");
    assert_eq!(out["cmd"], "debug.uiState");
}

#[test]
fn debug_http_read_request_id_falls_back_when_absent() {
    let id = crate::debug_http::request_id_from(&serde_json::json!({}));
    assert!(id.starts_with('r'), "没有 requestId 也要生成一个：{id}");
}

#[test]
fn debug_http_new_session_ui_action_mapping() {
    use crate::debug_http::DebugUiAction;
    assert_eq!(
        crate::debug_http::map_ui_action("ui.newSession"),
        Some(DebugUiAction::NewSession)
    );
}

#[test]
fn debug_http_new_session_ui_params_payload_shape() {
    let payload = crate::debug_http::ui_action_payload_with_params(
        "ui.newSession",
        &serde_json::json!({
            "serverId": "s1",
            "workspaceId": "w1",
            "agentPreset": "plan",
        }),
    );
    assert_eq!(payload["scope"], "ui");
    assert_eq!(payload["action"], "ui.newSession");
    assert_eq!(payload["serverId"], "s1");
    assert_eq!(payload["workspaceId"], "w1");
    assert_eq!(payload["agentPreset"], "plan");
}

#[test]
fn debug_http_new_session_ui_params_preset_is_optional() {
    let payload = crate::debug_http::ui_action_payload_with_params(
        "ui.newSession",
        &serde_json::json!({ "serverId": "s1", "workspaceId": "w1" }),
    );
    assert!(payload.get("agentPreset").is_none(), "没给 preset 就不要凭空塞字段");
}

#[test]
fn debug_http_new_session_ui_action_ack() {
    let body = r#"{"cmd":"ui.newSession","params":{"serverId":"s1","workspaceId":"w1"}}"#;
    let req = debug_request(
        "POST",
        "/invoke?token=s3cr3t",
        "Content-Type: application/json\r\n",
        body,
    );
    let (status, resp) = crate::debug_http::handle_request(&req, "s3cr3t", &debug_log_dir());
    assert_eq!(status, 200);
    let out: serde_json::Value = serde_json::from_str(&resp).expect("回包是 JSON");
    assert_eq!(out["action"], "ui.newSession");
}

#[test]
fn debug_http_stop_and_send_ui_action_mapping() {
    use crate::debug_http::DebugUiAction;
    assert_eq!(
        crate::debug_http::map_ui_action("ui.stopSession"),
        Some(DebugUiAction::StopSession)
    );
    assert_eq!(
        crate::debug_http::map_ui_action("ui.sendPrompt"),
        Some(DebugUiAction::SendPrompt)
    );
}

#[test]
fn debug_http_send_prompt_ui_payload_carries_text() {
    let payload = crate::debug_http::ui_action_payload_with_params(
        "ui.sendPrompt",
        &serde_json::json!({ "text": "继续" }),
    );
    assert_eq!(payload["scope"], "ui");
    assert_eq!(payload["action"], "ui.sendPrompt");
    assert_eq!(payload["text"], "继续");
}

#[test]
fn debug_http_stop_session_ui_payload_has_no_extra_params() {
    let payload =
        crate::debug_http::ui_action_payload_with_params("ui.stopSession", &serde_json::json!({}));
    assert_eq!(payload["action"], "ui.stopSession");
    assert!(payload.get("text").is_none(), "停止动作不应带 text");
}

#[test]
fn debug_http_stop_and_send_ui_action_ack() {
    for cmd in ["ui.stopSession", "ui.sendPrompt"] {
        let body = format!(r#"{{"cmd":"{cmd}","params":{{}}}}"#);
        let req = debug_request(
            "POST",
            "/invoke?token=s3cr3t",
            "Content-Type: application/json\r\n",
            &body,
        );
        let (status, resp) = crate::debug_http::handle_request(&req, "s3cr3t", &debug_log_dir());
        assert_eq!(status, 200, "{cmd} 必须落在 UI 动作白名单里");
        let out: serde_json::Value = serde_json::from_str(&resp).expect("回包是 JSON");
        assert_eq!(out["action"], cmd);
    }
}

#[test]
fn android_process_toggle_has_distinct_actions_in_every_locale() {
    for lang in generated::i18n::LANGS {
        let file = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../shell/i18n").join(format!("{lang}.json"));
        let catalog: serde_json::Value =
            serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
        let action = |key: &str| catalog[key].as_str().filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| panic!("{lang} 缺少过程切换动作 {key}"));
        assert_ne!(action("展开本轮过程"), action("收起本轮过程"), "{lang} 必须区分两种操作");
    }
}

#[test]
fn app_license_matches_repository_and_includes_restrictions() {
    let root_license = include_str!("../../../LICENSE");
    assert!(root_license.contains("LicenseRef-MITNC-1.0"));
    assert!(root_license.contains("NO CLAUDE EXCLUSION"));
    assert_eq!(root_license, include_str!("../LICENSE"));
    assert_eq!(root_license, include_str!("../../LICENSE"));
}
