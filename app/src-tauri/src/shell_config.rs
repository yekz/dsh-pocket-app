// 生成物，禁手改。事实源：app/shell/chrome-config.json
// 生成命令：node tools/generate-chrome-config.mjs
// 新鲜度守卫：test/guards/chrome-config.test.js
// 同 GeneratedContracts.kt 纪律：只改 JSON 再重新生成，不手改生成物。

// 事件名 / 命令名 / 数据域名常量。Rust 业务代码不写这些字符串字面量。

pub mod event {
  pub const KIND_ARTIFACTS: &str = "artifacts";
  pub const KIND_CREDITS: &str = "credits";
  pub const KIND_DEBUG: &str = "debug";
  pub const KIND_NAV: &str = "nav";
  pub const KIND_OPENPROGRESS: &str = "openProgress";
  pub const KIND_OVERVIEW: &str = "overview";
  pub const KIND_OVERVIEWLAYOUT: &str = "overviewLayout";
  pub const KIND_POCKET___ARTIFACTS: &str = "pocket://artifacts";
  pub const KIND_POCKET___CREDITS: &str = "pocket://credits";
  pub const KIND_POCKET___NAV: &str = "pocket://nav";
  pub const KIND_POCKET___OPEN_PROGRESS: &str = "pocket://open-progress";
  pub const KIND_POCKET___OVERVIEW: &str = "pocket://overview";
  pub const KIND_POCKET___OVERVIEW_LAYOUT: &str = "pocket://overview-layout";
  pub const KIND_POCKET___PROGRESS: &str = "pocket://progress";
  pub const KIND_POCKET___SESSIONS: &str = "pocket://sessions";
  pub const KIND_POCKET___SPLIT: &str = "pocket://split";
  pub const KIND_POCKET___SPLIT_LAYOUT: &str = "pocket://split-layout";
  pub const KIND_POCKET___STATUS: &str = "pocket://status";
  pub const KIND_POCKET___VIEW_MODE: &str = "pocket://view-mode";
  pub const KIND_READY: &str = "ready";
  pub const KIND_SESSIONS: &str = "sessions";
  pub const KIND_SESSIONSPATCH: &str = "sessionsPatch";
  pub const KIND_SESSIONSPROGRESS: &str = "sessionsProgress";
  pub const KIND_SPLIT: &str = "split";
  pub const KIND_SPLITLAYOUT: &str = "splitLayout";
  pub const KIND_STATUS: &str = "status";
  pub const KIND_TAILCATENROLLED: &str = "tailcatEnrolled";
  pub const KIND_UPDATE: &str = "update";
  pub const KIND_VIEWMODE: &str = "viewMode";
}

pub mod command {
  pub const METHOD_APP_PLATFORM: &str = "app_platform";
  pub const METHOD_APP_VERSION: &str = "app_version";
  pub const METHOD_FETCH_TEXT: &str = "fetch_text";
  pub const METHOD_GET_VIEW_MODE: &str = "get_view_mode";
  pub const METHOD_LIST_SERVERS: &str = "list_servers";
  pub const METHOD_LIVE_COUNTS: &str = "live_counts";
  pub const METHOD_OVERVIEW_STATE: &str = "overview_state";
  pub const METHOD_PERMISSION_OPENSYSTEMSETTINGS: &str = "permission.openSystemSettings";
  pub const METHOD_PERMISSION_QUERY: &str = "permission.query";
  pub const METHOD_PERMISSION_REQUEST: &str = "permission.request";
  pub const METHOD_REMOTESIDEBAR_TOGGLE: &str = "remoteSidebar.toggle";
  pub const METHOD_SESSIONS_REFRESH: &str = "sessions_refresh";
  pub const METHOD_SHELL_BOOTSTRAP: &str = "shell.bootstrap";
  pub const METHOD_SHELL_CHECKUPDATE: &str = "shell.checkUpdate";
  pub const METHOD_SHELL_FETCHFILE: &str = "shell.fetchFile";
  pub const METHOD_SHELL_LIVE: &str = "shell.live";
  pub const METHOD_SHELL_LOGWRITE: &str = "shell.logWrite";
  pub const METHOD_SHELL_NAVACK: &str = "shell.navAck";
  pub const METHOD_SHELL_NAVSTATE: &str = "shell.navState";
  pub const METHOD_SHELL_SAVESERVER: &str = "shell.saveServer";
  pub const METHOD_SHELL_SESSIONS: &str = "shell.sessions";
  pub const METHOD_SHELL_STATUS: &str = "shell.status";
  pub const METHOD_SPLIT_STATE: &str = "split_state";
  pub const METHOD_STATUS_ALL: &str = "status_all";
}

pub mod domain {
  pub const DOMAIN_ARTIFACTS: &str = "artifacts";
  pub const DOMAIN_CREDITS: &str = "credits";
  pub const DOMAIN_LAYOUT: &str = "layout";
  pub const DOMAIN_LIVE: &str = "live";
  pub const DOMAIN_NAV: &str = "nav";
  pub const DOMAIN_SERVERS: &str = "servers";
  pub const DOMAIN_SESSIONS: &str = "sessions";
  pub const DOMAIN_STATUS: &str = "status";
  pub const DOMAIN_UPDATE: &str = "update";
}

pub mod profile {
  pub const PROFILE_DESKTOP: &str = "desktop";
  pub const PROFILE_PHONE: &str = "phone";
  pub const PROFILE_TABLET: &str = "tablet";
  pub const PROFILE_WIDE_PHONE: &str = "wide-phone";
}

pub mod component {
  pub const COMPONENT_ATTACHMENTSURFACE: &str = "attachmentSurface";
  pub const COMPONENT_CRASHLOGSURFACE: &str = "crashLogSurface";
  pub const COMPONENT_DOWNLOADSURFACE: &str = "downloadSurface";
  pub const COMPONENT_DRAWERFOOTER: &str = "drawerFooter";
  pub const COMPONENT_FOOTBAR: &str = "footBar";
  pub const COMPONENT_FOREGROUNDSERVICE: &str = "foregroundService";
  pub const COMPONENT_LEFTDRAWER: &str = "leftDrawer";
  pub const COMPONENT_LIVECAPSULE: &str = "liveCapsule";
  pub const COMPONENT_LIVEPANEL: &str = "livePanel";
  pub const COMPONENT_NAVAUTHORITY: &str = "navAuthority";
  pub const COMPONENT_OPENPROGRESSOVERLAY: &str = "openProgressOverlay";
  pub const COMPONENT_PERMISSIONSURFACE: &str = "permissionSurface";
  pub const COMPONENT_RAIL: &str = "rail";
  pub const COMPONENT_REMOTERIGHTSIDEBAR: &str = "remoteRightSidebar";
  pub const COMPONENT_RIGHTDRAWER: &str = "rightDrawer";
  pub const COMPONENT_SCANSURFACE: &str = "scanSurface";
  pub const COMPONENT_SETTINGS: &str = "settings";
  pub const COMPONENT_SPLITCELLPOOL: &str = "splitCellPool";
  pub const COMPONENT_SPLITOVERVIEW: &str = "splitOverview";
  pub const COMPONENT_SSESUBSCRIBER: &str = "sseSubscriber";
  pub const COMPONENT_TOPBAR: &str = "topBar";
  pub const COMPONENT_WEBVIEWSTAGE: &str = "webviewStage";
}

pub mod setting {
  pub const ITEM_CACHE_CLEAR: &str = "cache.clear";
  pub const ITEM_CLIPBOARD_WRITE: &str = "clipboard.write";
  pub const ITEM_CRASH_RECORD: &str = "crash.record";
  pub const ITEM_FILE_DOWNLOAD: &str = "file.download";
  pub const ITEM_KEEPALIVE_SERVICE: &str = "keepAlive.service";
  pub const ITEM_LOG_DIAGNOSTIC: &str = "log.diagnostic";
  pub const ITEM_MEDIA_PICK: &str = "media.pick";
  pub const ITEM_NOTIFICATION_PREFERENCE: &str = "notification.preference";
  pub const ITEM_NOTIFICATION_SYSTEMPERMISSION: &str = "notification.systemPermission";
  pub const ITEM_SCAN_ADDSERVER: &str = "scan.addServer";
  pub const ITEM_SCREEN_ORIENTATION: &str = "screen.orientation";
  pub const ITEM_SERVER_MANAGER: &str = "server.manager";
  pub const ITEM_THEME_COLOR: &str = "theme.color";
  pub const ITEM_UPDATE_CHECK: &str = "update.check";
  pub const ITEM_VIEW_MODE: &str = "view.mode";
}

pub mod capability {
  pub static PROFILE_DESKTOP: &[&str] = &[
    "clipboard.write", "media.pick", "permission.openSystemSettings", "permission.query", "permission.request", "shell.archive", "shell.bootstrap", "shell.checkUpdate", "shell.deleteServer", "shell.fetchDiff", "shell.fetchFile", "shell.lineFailed", "shell.lineRelayPort", "shell.live", "shell.logLevel", "shell.logTz", "shell.logWrite", "shell.navAck", "shell.navState", "shell.newSession", "shell.notifySet", "shell.notifySetKind", "shell.openExternal", "shell.openSession", "shell.relaySlots", "shell.residentTarget", "shell.saveServer", "shell.sessions", "shell.setLanCapable", "shell.setPollingPaused", "shell.status", "shell.suppressWebNav", "shell.tailcatIdentity", "shell.tailcatStatus", "shell.tailcatTrace", "shell.viewMode", "tauri:dialog", "tauri:fs",
  ];
  pub static PROFILE_PHONE: &[&str] = &[
    "cache.clear", "clipboard.write", "keepAlive.service", "media.pick", "notification.systemPermission", "permission.openSystemSettings", "permission.query", "permission.request", "screen.orientation", "shell.archive", "shell.bootstrap", "shell.checkUpdate", "shell.deleteServer", "shell.fetchDiff", "shell.fetchFile", "shell.lineFailed", "shell.lineRelayPort", "shell.live", "shell.logLevel", "shell.logTz", "shell.logWrite", "shell.navAck", "shell.navState", "shell.newSession", "shell.notifySet", "shell.notifySetKind", "shell.openExternal", "shell.openSession", "shell.relaySlots", "shell.residentTarget", "shell.saveServer", "shell.sessions", "shell.setLanCapable", "shell.setPollingPaused", "shell.status", "shell.suppressWebNav", "shell.tailcatIdentity", "shell.tailcatStatus", "shell.tailcatTrace", "shell.viewMode",
  ];
  pub static PROFILE_TABLET: &[&str] = &[
    "cache.clear", "clipboard.write", "keepAlive.service", "media.pick", "notification.systemPermission", "permission.openSystemSettings", "permission.query", "permission.request", "screen.orientation", "shell.archive", "shell.bootstrap", "shell.checkUpdate", "shell.deleteServer", "shell.fetchDiff", "shell.fetchFile", "shell.lineFailed", "shell.lineRelayPort", "shell.live", "shell.logLevel", "shell.logTz", "shell.logWrite", "shell.navAck", "shell.navState", "shell.newSession", "shell.notifySet", "shell.notifySetKind", "shell.openExternal", "shell.openSession", "shell.relaySlots", "shell.residentTarget", "shell.saveServer", "shell.sessions", "shell.setLanCapable", "shell.setPollingPaused", "shell.status", "shell.suppressWebNav", "shell.tailcatIdentity", "shell.tailcatStatus", "shell.tailcatTrace", "shell.viewMode",
  ];
  pub static PROFILE_WIDE_PHONE: &[&str] = &[
    "cache.clear", "clipboard.write", "keepAlive.service", "media.pick", "notification.systemPermission", "permission.openSystemSettings", "permission.query", "permission.request", "screen.orientation", "shell.archive", "shell.bootstrap", "shell.checkUpdate", "shell.deleteServer", "shell.fetchDiff", "shell.fetchFile", "shell.lineFailed", "shell.lineRelayPort", "shell.live", "shell.logLevel", "shell.logTz", "shell.logWrite", "shell.navAck", "shell.navState", "shell.newSession", "shell.notifySet", "shell.notifySetKind", "shell.openExternal", "shell.openSession", "shell.relaySlots", "shell.residentTarget", "shell.saveServer", "shell.sessions", "shell.setLanCapable", "shell.setPollingPaused", "shell.status", "shell.suppressWebNav", "shell.tailcatIdentity", "shell.tailcatStatus", "shell.tailcatTrace", "shell.viewMode",
  ];

  pub fn for_profile(profile: &str) -> &'static [&'static str] {
    match profile {
      "desktop" => PROFILE_DESKTOP,
      "phone" => PROFILE_PHONE,
      "tablet" => PROFILE_TABLET,
      "wide-phone" => PROFILE_WIDE_PHONE,
      _ => &[],
    }
  }
}

pub mod resolver {
  pub struct ProfileResolver {
    pub signal_priority: &'static [&'static str],
    pub combinator: &'static str,
    pub fallback: Option<&'static str>,
    pub hysteresis_ms: u64,
  }

  pub static RESOLVER_PHONE: ProfileResolver = ProfileResolver {
    signal_priority: &["platform", "foldState", "windowWidth", "smallestWidthDp"],
    combinator: "AND",
    fallback: None,
    hysteresis_ms: 300,
  };
  pub static RESOLVER_WIDE_PHONE: ProfileResolver = ProfileResolver {
    signal_priority: &["platform", "foldState", "windowWidth", "smallestWidthDp"],
    combinator: "AND",
    fallback: Some("phone"),
    hysteresis_ms: 300,
  };
  pub static RESOLVER_TABLET: ProfileResolver = ProfileResolver {
    signal_priority: &["platform", "foldState", "windowWidth", "smallestWidthDp"],
    combinator: "AND",
    fallback: Some("phone"),
    hysteresis_ms: 300,
  };
  pub static RESOLVER_DESKTOP: ProfileResolver = ProfileResolver {
    signal_priority: &["platform", "foldState", "windowWidth", "smallestWidthDp"],
    combinator: "AND",
    fallback: Some("phone"),
    hysteresis_ms: 300,
  };
  pub fn for_profile(profile: &str) -> Option<&'static ProfileResolver> {
    match profile {
      "desktop" => Some(&RESOLVER_DESKTOP),
      "phone" => Some(&RESOLVER_PHONE),
      "tablet" => Some(&RESOLVER_TABLET),
      "wide-phone" => Some(&RESOLVER_WIDE_PHONE),
      _ => None,
    }
  }
}

pub mod transition {
  pub struct Transition {
    pub owner: &'static str,
    pub action: &'static str,
  }
  pub struct Transitions {
    pub keep: Transition,
    pub close: Transition,
    pub reset: Transition,
  }
  pub static TRANSITION_PHONE: Transitions = Transitions {
    keep: Transition { owner: "shell", action: "retain" },
    close: Transition { owner: "shell", action: "dispose" },
    reset: Transition { owner: "rust", action: "republish" },
  };
  pub static TRANSITION_WIDE_PHONE: Transitions = Transitions {
    keep: Transition { owner: "shell", action: "retain" },
    close: Transition { owner: "shell", action: "dispose" },
    reset: Transition { owner: "rust", action: "republish" },
  };
  pub static TRANSITION_TABLET: Transitions = Transitions {
    keep: Transition { owner: "shell", action: "retain" },
    close: Transition { owner: "shell", action: "dispose" },
    reset: Transition { owner: "rust", action: "republish" },
  };
  pub static TRANSITION_DESKTOP: Transitions = Transitions {
    keep: Transition { owner: "shell", action: "retain" },
    close: Transition { owner: "shell", action: "dispose" },
    reset: Transition { owner: "rust", action: "republish" },
  };
  pub fn for_profile(profile: &str) -> Option<&'static Transitions> {
    match profile {
      "desktop" => Some(&TRANSITION_DESKTOP),
      "phone" => Some(&TRANSITION_PHONE),
      "tablet" => Some(&TRANSITION_TABLET),
      "wide-phone" => Some(&TRANSITION_WIDE_PHONE),
      _ => None,
    }
  }
}

pub mod interactions {
  pub const EDGE_COMPONENT: &str = "leftDrawer";
  pub const EDGE_SIDE: &str = "left";
  pub const EDGE_PX: u32 = 32;
  pub const LOCK_AXIS: &str = "horizontal";
  pub const EDGE_PASSIVE: bool = false;
  pub const EDGE_CAPTURE: bool = true;
  pub const PREVENT_DEFAULT_AFTER_AXIS_LOCK: bool = true;
  pub const VERTICAL_SCROLL_PASS_THROUGH: bool = true;
  pub const FALLBACK_ENTRY_POINT: &str = "footBar";

  pub struct Hook {
    pub id: &'static str,
    pub platform: &'static str,
    pub source: &'static str,
    pub symbols: &'static [&'static str],
    pub required: bool,
  }
  pub static HOOK_SYSTEMGESTUREEXCLUSION: Hook = Hook {
    id: "systemGestureExclusion",
    platform: "android",
    source: "app/src-tauri/gen/android/app/src/main/java/com/yekz/dshpocket/MainActivity.kt",
    symbols: &["systemGestureExclusionRects", "applyEdgeExclusion", "addOnLayoutChangeListener"],
    required: true,
  };
  pub static HOOK_BACKPRESSED: Hook = Hook {
    id: "backPressed",
    platform: "android",
    source: "app/src-tauri/gen/android/app/src/main/java/com/yekz/dshpocket/MainActivity.kt",
    symbols: &["OnBackPressedCallback", "__pocketCloseDrawer"],
    required: true,
  };
  pub static HOOK_NATIVEDRAG: Hook = Hook {
    id: "nativeDrag",
    platform: "android",
    source: "app/src-tauri/gen/android/app/src/main/java/com/yekz/dshpocket/MainActivity.kt",
    symbols: &["drawerDrag", "PocketUI"],
    required: true,
  };
  pub static HOOK_FACADETOUCH: Hook = Hook {
    id: "facadeTouch",
    platform: "any",
    source: "app/src-tauri/src/lib.rs",
    symbols: &["EDGE_PX = 32", "passive: false, capture: true", "touchstart"],
    required: true,
  };
  pub static HOOK_GESTURESTATE: Hook = Hook {
    id: "gestureState",
    platform: "any",
    source: "app/src-tauri/src/lib.rs",
    symbols: &["window.__pocketDrawer =", "state: function", "touched"],
    required: true,
  };
  pub static HOOK_DESKTOPNOEXCLUSION: Hook = Hook {
    id: "desktopNoExclusion",
    platform: "desktop",
    source: "app/src/main.js",
    symbols: &["chrome-config.json"],
    required: false,
  };
  pub static PLATFORM_HOOKS: &[&Hook] = &[
    &HOOK_SYSTEMGESTUREEXCLUSION,
    &HOOK_BACKPRESSED,
    &HOOK_NATIVEDRAG,
    &HOOK_FACADETOUCH,
    &HOOK_GESTURESTATE,
    &HOOK_DESKTOPNOEXCLUSION,
  ];

  pub fn hook_present(platform: &str, id: &str) -> bool {
    PLATFORM_HOOKS.iter().any(|h| (h.platform == platform || h.platform == "any") && h.id == id)
  }
  pub const ANIM_DRAWERSETTLEMS: u64 = 240;
  pub const ANIM_DRAWERDISMISSMS: u64 = 200;
  pub const ANIM_CAPSULETOGGLEMS: u64 = 180;
  pub const ANIM_PANELFADEMS: u64 = 160;
  pub const PITFALL_REF: &str = "docs/CHANGE_CHECKLIST-PITFALLS.md §3.4";
}
