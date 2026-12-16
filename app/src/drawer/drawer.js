// 共享抽屉：本地页以 ES module import，远程页由 Rust 内联后以 IIFE 求值。
// 数据、线路、跳转、主题、选色全部由宿主 adapter 提供，本模块只画壳给的数据。

// 远程页以 IIFE 内联本文件，拿不到 ES module 的 t()；走 main.js 挂的全局桥。
function dk(key) {
  return window.__pocketT ? window.__pocketT(key) : key;
}

/** 根节点选择器候选：本地页与远程页各有自己的挂载点。 */
var DRAWER_ROOTS = ['#__pocket_drawer', '#drawer', '[data-pocket-drawer]'];
/** 左栏根节点候选：版本号与工具键从抽屉底栏移到左侧竖条。 */
var RAIL_ROOTS = ['#__pocket_rail', '#pocket-rail', '[data-pocket-rail]'];
var foldedKeys = [];
var activeSessionId = null;
var goalInfo = null;
var drawerHost = null;
var drawerRoot = null;
var railRoot = null;
var openState = null;
var lastSignature = '';
var mounted = false;
var syncingCollapse = false;

var liveSnapshot = null;
var footRoot = null;
var panelRoot = null;
var panelOpen = false;
var timelineSection = 0;
var chronicleFilter = 0;
var selectedTree = '';
var collapsedTimelineNodes = [];
var goalExpanded = false;
var teamShowAll = false;
var seenAt = {};
var actionedAt = {};
var archiving = {};
var drawerFoldedKeys = [];
var versionHintUntil = 0;
var lastStatusSig = '';
var lastLiveSig = '';
var gesture = null;

var FOOT_ROOTS = ['#__pocket_footbar', '#pocket-footbar', '[data-pocket-footbar]'];
var PANEL_ROOTS = ['#__pocket_live_panel', '#pocket-live-panel', '.dsh-drawer-live-layer', '[data-pocket-live-panel]'];

function fn(host, name) {
  return host && typeof host[name] === 'function' ? host[name] : null;
}

function call(host, name) {
  var f = fn(host, name);
  if (!f) return undefined;
  return f.apply(host, Array.prototype.slice.call(arguments, 2));
}

function caps(host) {
  return (host && host.capabilities) || {};
}

// 底栏图标：与远端注入底栏同一套 15px 线性 SVG，不用字符（☰/▤/▥/⟳），
// 字符在不同平台字形不一致，看起来像随手画的。
var BAR_ICONS = {
  drawer: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h16M4 18h16"/></svg>',
  menu: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></svg>',
  panel: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/></svg>'
};

function safeStoreGet(host, key) {
  var f = fn(host, 'getCollapsed');
  if (f) {
    try { return f.call(host, key); } catch (_) { return false; }
  }
  try {
    if (typeof localStorage !== 'undefined') return localStorage.getItem(key) === '1';
  } catch (_) {}
  return false;
}

function safeStoreSet(host, key, value) {
  var f = fn(host, 'setCollapsed');
  if (f) {
    try { f.call(host, key, value); } catch (_) {}
    return;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      if (value) localStorage.setItem(key, '1');
      else localStorage.removeItem(key);
    }
  } catch (_) {}
}

function foldKey(serverId, wsId) {
  return String(serverId || '') + ':' + String(wsId || '');
}

function isFolded(host, serverId, wsId) {
  return foldedKeys.indexOf(foldKey(serverId, wsId)) >= 0;
}

function setFolded(host, serverId, wsId, value) {
  var key = foldKey(serverId, wsId);
  var index = foldedKeys.indexOf(key);
  if (value && index < 0) foldedKeys.push(key);
  if (!value && index >= 0) foldedKeys.splice(index, 1);
  safeStoreSet(host, key, value);
}

function readFolded(host) {
  var out = [];
  var servers = dataOf(host).servers || [];
  for (var i = 0; i < servers.length; i++) {
    var s = servers[i];
    var workspaces = s.workspaces || [];
    for (var j = 0; j < workspaces.length; j++) {
      var key = foldKey(s.id, workspaces[j].id);
      if (safeStoreGet(host, key)) out.push(key);
    }
  }
  foldedKeys = out;
}

function dataOf(host) {
  var snap = call(host, 'getData');
  return snap && typeof snap === 'object' ? snap : { at: 0, pending: false, servers: [] };
}

function statusOf(host) {
  var map = call(host, 'getStatus');
  return map && typeof map === 'object' ? map : {};
}

function lineFor(host, server, statusMap) {
  var id = server && server.id;
  var status = (statusMap && id != null ? statusMap[id] : null) || {};
  var ms = status.ms != null ? status.ms : server.ms;
  var channel = status.channel || server.channel || '';
  // 线路称呼统一三档：内网 / 中转 / Tailcat。宿主没给 lineLabel 时按 channel 映射，
  // 不要直接显示 lan/war 这类内部标识。
  var LABELS = { lan: dk('内网'), wan: dk('中转'), relay: dk('中转'), tailcat: 'Tailcat' };
  var label = server.lineLabel || status.lineLabel || LABELS[channel] || '';
  var text = label || '';
  if (server.switching || status.switching) return dk('切换中');
  if (ms != null && ms !== '' && ms !== 0) text += ' ' + ms + 'ms';
  return text;
}

function currentSessionId(host) {
  var f = fn(host, 'getCurrentSessionId');
  if (f) return f.call(host);
  return activeSessionId;
}

function sessionTitle(session) {
  var t = session.displayTitle || session.title || '';
  if (!t || session.untitled || t === session.id || t === String(session.id)) return dk('新会话');
  return t;
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHref(url) {
  var s = String(url == null ? '' : url);
  return /^(https?:\/\/|dshpocket:\/\/|tauri:\/\/|\/|#)/i.test(s) ? s : '#';
}

function iconMarkup(name) {
  var paths = {
    window: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M3.5 9h17"/>',
    split: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M12 4.5v15"/>',
    overview: '<rect x="3.5" y="4.5" width="7" height="6" rx="1.4"/><rect x="13.5" y="4.5" width="7" height="6" rx="1.4"/><rect x="3.5" y="13" width="7" height="6" rx="1.4"/><rect x="13.5" y="13" width="7" height="6" rx="1.4"/>',
    clean: '<path d="M5 7h14M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7"/><path d="M7 7l1 12a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2l1-12"/><path d="M10 11v6M14 11v6"/>',
    theme: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/>',
    palette: '<path d="M12 3a9 9 0 1 0 0 18h1.4a2 2 0 0 0 1.4-3.4 1.6 1.6 0 0 1 1.1-2.7H18a3 3 0 0 0 3-3A9 9 0 0 0 12 3Z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7" r="1"/><circle cx="15" cy="7.5" r="1"/>',
    settings: '<path d="M4 8h7"/><path d="M17 8h3"/><circle cx="14" cy="8" r="2.1"/><path d="M4 16h3"/><path d="M13 16h7"/><circle cx="10" cy="16" r="2.1"/>',
    // 与安卓 Glyphs 对齐：细线 SVG，不用字符，避免各平台字形不一致。
    caretDown: '<path d="M6 9l4 4 4-4"/>',
    caretRight: '<path d="M9 6l4 4-4 4"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    // 进行中区的徽标图标：与安卓 Glyphs.Team / Glyphs.TaskList 同形。
    team: '<circle cx="9" cy="8" r="3"/><path d="M3 19a6 6 0 0 1 12 0"/><circle cx="17" cy="9" r="2"/><path d="M15 19a4 4 0 0 1 6-3.4"/>',
    tasklist: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 10l2 2 4-4"/><path d="M8 16h8"/>',
    target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>',
    archive: '<path d="M4 7h16M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M10 11v6M14 11v6"/>'
  };
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (paths[name] || '') + '</svg>';
}

// App 图标：与 app/app-icon.svg（日）与 app-icon-night.svg（夜）同一几何。
// 几何 P 由 5 个矩形拼成，不是 path 描出来的；配色走 CSS 变量，日夜跟着换。
function appMark() {
  return '<div class="dsh-drawer-appmark" title="DSH Pocket" aria-hidden="true">' +
    '<svg viewBox="0 0 36 36">' +
    '<rect class="dsh-drawer-appmark-bg" width="36" height="36" rx="8"/>' +
    '<g class="dsh-drawer-appmark-ink">' +
    '<rect x="9" y="8" width="3.4" height="20"/>' +
    '<rect x="12.4" y="8" width="10" height="3.4"/>' +
    '<rect x="22.4" y="11.4" width="3.4" height="3.4"/>' +
    '<rect x="12.4" y="14.8" width="10" height="3.4"/>' +
    '</g>' +
    '<rect class="dsh-drawer-appmark-accent" x="22.4" y="21.2" width="3.4" height="3.4"/>' +
    '</svg></div>';
}


function strValue(o, key) {
  if (!o) return '';
  var v = o[key];
  if (v == null) return '';
  var s = String(v);
  return s === 'null' || s === 'NULL' ? '' : s;
}

function numValue(o, key, fallback) {
  if (!o) return fallback || 0;
  var v = o[key];
  if (v == null || v === '') return fallback || 0;
  var n = Number(v);
  return isFinite(n) ? n : (fallback || 0);
}

function boolValue(o, key) {
  return !!(o && o[key] === true);
}

function arrValue(o, key) {
  if (!o) return [];
  return Array.isArray(o[key]) ? o[key] : [];
}

function objValue(o, key) {
  if (!o) return null;
  var v = o[key];
  return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
}

function normalizeSegment(o) {
  return { state: strValue(o, 'state') || 'pending', progress: Math.max(0, Math.min(1, numValue(o, 'progress', 0))) };
}

function normalizeTimelineTask(o) {
  var done = arrValue(o, 'done');
  return {
    title: strValue(o, 'title'),
    status: strValue(o, 'status') || 'pending',
    priority: strValue(o, 'priority'),
    details: strValue(o, 'details'),
    note: strValue(o, 'note'),
    doneX: done.length >= 2 ? numValue({ v: done[0] }, 'v', 0) : 0,
    doneTotal: done.length >= 2 ? numValue({ v: done[1] }, 'v', 0) : 0,
    id: strValue(o, 'id'),
    parent: strValue(o, 'parent'),
    group: boolValue(o, 'group'),
    progress: Math.max(0, Math.min(1, numValue(o, 'progress', 0)))
  };
}

function normalizeReport(o) {
  return {
    level: numValue(o, 'level', 0),
    start: numValue(o, 'start', 0),
    end: numValue(o, 'end', 0),
    source: strValue(o, 'source'),
    toolCount: numValue(o, 'toolCount', 0),
    progress: arrValue(o, 'progress').map(function (p) { return strValue({ v: p }, 'v'); }).filter(Boolean)
  };
}

function normalizeChronicleView(o) {
  var v = o || {};
  var counts = v.counts || {};
  var entries = arrValue(v, 'entries').map(function (e) {
    e = e || {};
    var rep = e.report || {};
    var events = arrValue(e, 'events');
    var first = events[0] || {};
    var ann = e.annotation || {};
    return {
      kind: strValue(e, 'kind'), at: numValue(e, 'at', 0), gapAfterMs: numValue(e, 'gapAfterMs', 0),
      level: numValue(rep, 'level', 0), windowStart: numValue(e, 'windowStart', 0),
      windowEnd: numValue(e, 'windowEnd', 0), source: strValue(rep, 'source'),
      toolCount: numValue(rep, 'toolCount', 0), workMs: numValue(rep, 'workMs', 0),
      progress: arrValue(rep, 'progress').map(function (p) { return strValue({ v: p }, 'v'); }).filter(Boolean),
      uncertainties: arrValue(rep, 'uncertainties').map(function (p) { return strValue({ v: p }, 'v'); }).filter(Boolean),
      userActions: arrValue(rep, 'userActions').map(function (p) { return strValue({ v: p }, 'v'); }).filter(Boolean),
      taskTitle: strValue(first, 'taskTitle'), taskStatus: strValue(first, 'status'),
      eventCount: events.length, discussionText: strValue(ann, 'text'),
      answered: !!ann.reply || !!ann.outcome
    };
  });
  return { entries: entries, counts: {
    all: numValue(counts, 'all', 0), reports: numValue(counts, 'reports', 0),
    milestones: numValue(counts, 'milestones', 0), discussions: numValue(counts, 'discussions', 0),
  } };
}

function normalizeChronicle(o) {
  var v = o || {};
  return { all: normalizeChronicleView(v.all), reports: normalizeChronicleView(v.reports),
    milestones: normalizeChronicleView(v.milestones), discussions: normalizeChronicleView(v.discussions) };
}

function normalizeTree(o) {
  return {
    enabled: boolValue(o, 'enabled'),
    activeTreeId: strValue(o, 'activeTreeId'),
    activeTreeTitle: strValue(o, 'activeTreeTitle'),
    total: numValue(o, 'total', 0),
    completed: numValue(o, 'completed', 0),
    inProgress: numValue(o, 'inProgress', 0),
    active: boolValue(o, 'active'),
    items: arrValue(o, 'items').map(normalizeTimelineTask),
    nodes: arrValue(o, 'nodes').map(normalizeTimelineTask),
    segments: arrValue(o, 'segments').map(normalizeSegment)
  };
}

function normalizeGoal(o) {
  if (!o || !Object.prototype.hasOwnProperty.call(o, 'objective')) return null;
  return {
    objective: strValue(o, 'objective'),
    phase: strValue(o, 'phase') || 'active',
    roundsStarted: numValue(o, 'roundsStarted', 0),
    maxRounds: numValue(o, 'maxRounds', 0),
    updatedAt: numValue(o, 'updatedAt', 0),
    blockedReason: strValue(o, 'blockedReason')
  };
}

function normalizeAgent(o) {
  var tokens = o && o.tokens != null && o.tokens !== -1 && o.tokens !== 'null' ? numValue(o, 'tokens', 0) : null;
  var active = o && o.activeMs != null && o.activeMs !== -1 && o.activeMs !== 'null' ? numValue(o, 'activeMs', 0) : null;
  return {
    label: strValue(o, 'label') || strValue(o, 'id'),
    startAt: numValue(o, 'startAt', 0),
    running: boolValue(o, 'running'),
    tokens: tokens,
    activeMs: active
  };
}

function normalizeTask(o) {
  return {
    id: strValue(o, 'id'),
    subject: strValue(o, 'subject'),
    status: strValue(o, 'status') || 'pending',
    ownerName: strValue(o, 'ownerName'),
    ready: boolValue(o, 'ready'),
    blockedBy: numValue(o, 'blockedBy', 0)
  };
}

function parseLiveSnapshot(raw) {
  var root = raw;
  if (typeof raw === 'string') {
    var text = raw.trim();
    if (!text || text.charAt(0) !== '{') return null;
    try { root = JSON.parse(text); } catch (e) { return null; }
  }
  if (!root || typeof root !== 'object' || Array.isArray(root)) return null;
  if (strValue(root, 'error')) return null;
  if (root.__normalized === true) return root;
  var todos = objValue(root, 'todos');
  var agents = objValue(root, 'agents');
  var team = objValue(root, 'team');
  var timeline = objValue(root, 'timeline') || {};
  return {
    __normalized: true,
    todoItems: arrValue(todos, 'items').map(function (o) {
      return { content: strValue(o, 'content'), status: strValue(o, 'status') || 'pending' };
    }),
    todoSegments: arrValue(todos, 'segments').map(normalizeSegment),
    todoTotal: numValue(todos, 'total', 0),
    todoCompleted: numValue(todos, 'completed', 0),
    todoInProgress: numValue(todos, 'inProgress', 0),
    agents: arrValue(agents, 'members').map(normalizeAgent),
    agentTotal: numValue(agents, 'total', 0),
    agentRunning: numValue(agents, 'running', 0),
    goal: normalizeGoal(objValue(root, 'goal')),
    team: {
      enabled: boolValue(team, 'enabled'),
      total: numValue(team, 'total', 0),
      open: numValue(team, 'open', 0),
      tasks: arrValue(team, 'tasks').map(normalizeTask)
    },
    timeline: {
      enabled: boolValue(timeline, 'enabled'),
      activeTreeId: strValue(timeline, 'activeTreeId'),
      activeTreeTitle: strValue(timeline, 'activeTreeTitle'),
      total: numValue(timeline, 'total', 0),
      completed: numValue(timeline, 'completed', 0),
      inProgress: numValue(timeline, 'inProgress', 0),
      reportCount: numValue(timeline, 'reportCount', 0),
      items: arrValue(timeline, 'items').map(normalizeTimelineTask),
      nodes: arrValue(timeline, 'nodes').map(normalizeTimelineTask),
      segments: arrValue(timeline, 'segments').map(normalizeSegment),
      reports: arrValue(timeline, 'reports').map(normalizeReport),
      trees: arrValue(timeline, 'trees').map(normalizeTree),
      chronicle: normalizeChronicle(timeline.chronicle)
    }
  };
}

function hhmm(at) {
  if (!at || at <= 0) return '—';
  var d = new Date(at);
  if (isNaN(d.getTime())) return '—';
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

/** 休止/耗时的人读文字；不足 1 分钟按 1 分钟算，与 Kotlin durationText 同口径。 */
function durText(ms) {
  var mins = Math.max(1, Math.floor((ms || 0) / 60000));
  var hours = Math.floor(mins / 60);
  var rest = mins % 60;
  if (hours > 0) return rest > 0 ? (hours + dk(' 小时 ') + rest + dk(' 分钟')) : (hours + dk(' 小时'));
  return mins + dk(' 分钟');
}

function formatWan(tokens) {
  if (tokens == null) return '';
  var wan = Math.round(tokens / 10000 * 10) / 10;
  return (wan % 1 === 0 ? String(wan.toFixed(0)) : String(wan)) + dk('万');
}

function elapsedText(activeMs) {
  if (activeMs == null || activeMs < 0) return dk('时长未知');
  var mins = Math.floor(activeMs / 60000);
  var hours = Math.floor(mins / 60);
  var rest = mins % 60;
  if (hours > 0) return rest > 0 ? hours + dk(' 小时 ') + rest + dk(' 分钟') : hours + dk(' 小时');
  return mins + dk(' 分钟');
}

function percentText(x, total) {
  if (!total || total <= 0) return '—';
  var pct = Math.round(x / total * 1000) / 10;
  return (pct % 1 === 0 ? String(pct.toFixed(0)) : String(pct)) + '%';
}

function rowPercent(item) {
  return percentText(numValue(item, 'doneX', 0), numValue(item, 'doneTotal', 0));
}

function segmentBarMarkup(segments, total, completed, inProgress, extraClass) {
  var list = segments && segments.length ? segments : null;
  var n = list ? list.length : Math.max(0, Number(total) || 0);
  if (n <= 0) return '';
  var cls = 'dsh-drawer-segbar' + (extraClass ? ' ' + extraClass : '');
  var cells = '';
  for (var i = 0; i < n && i < 40; i++) {
    var state = 'pending';
    var fill = 0;
    if (list) {
      var seg = list[i] || {};
      var rawState = strValue(seg, 'state');
      if (rawState === 'completed' || rawState === 'done') state = 'done';
      else if (rawState === 'inProgress' || rawState === 'active' || rawState === 'in_progress') state = 'now';
      else if (rawState === 'blocked') state = 'blocked';
      var p = numValue(seg, 'progress', 0);
      fill = p > 0 ? Math.max(0, Math.min(100, p * 100)) : 100;
    } else {
      if (i < completed) { state = 'done'; fill = 100; }
      else if (i < Number(completed) + Number(inProgress)) { state = 'now'; fill = 100; }
    }
    var style = state === 'pending' || fill <= 0 ? '' : ' style="background:linear-gradient(to right,var(--dsh-drawer-' + (state === 'done' ? 'live-done' : state === 'now' ? 'live-clay' : 'live-off') + ') 0 ' + fill + '%,var(--dsh-drawer-live-track) ' + fill + '% 100%)"';
    cells += '<i class="seg-' + state + '"' + style + '></i>';
  }
  return '<div class="' + cls + '" aria-hidden="true">' + cells + '</div>';
}

function sessionState(host, session, serverId) {
  if (!session) return 'IDLE';
  var sid = strValue(session, 'id');
  var updated = numValue(session, 'updatedAt', 0);
  if (strValue(session, 'waiting')) return 'ASK';
  if (strValue(session, 'error') && !(actionedAt[sid] >= updated && updated > 0)) return 'ERROR';
  if (session.running === true) return 'RUNNING';
  var current = currentSessionId(host);
  var isCurrent = sid === current || sid === activeSessionId;
  // 已读时间优先问宿主（本地页存在 localStorage，重启仍在），拿不到再用内存表。
  var seen = 0;
  var seenFn = fn(host, 'getSeenAt');
  if (seenFn) { try { seen = Number(seenFn.call(host, serverId, sid)) || 0; } catch (e) { seen = 0; } }
  if (!seen) seen = seenAt[sid] || 0;
  // 当前正在看的那条不算待查看：屏幕上就是它的内容，再标蓝等于让人反复确认。
  if (!isCurrent && !session.blank && updated > 0 && updated > seen) return 'REVIEW';
  return 'IDLE';
}

// 内置的 40 个品牌图标（构建期从 claude-style 裁好，与 app/src/brand-marks.json 同源）。
// 由宿主 adapter 注入：本地页 import JSON，远程页由 Rust 内联同一份常量。
var brandMarksCache = null;
function getBrandMarks(host) {
  if (brandMarksCache && Object.keys(brandMarksCache).length) return brandMarksCache;
  var f = fn(host, 'getBrandMarks');
  var marks = f ? f.call(host) : null;
  // 空结果不缓存：初始化早期 adapter 可能还没就绪，缓存空对象会让品牌图标永远出不来。
  if (marks && Object.keys(marks).length) brandMarksCache = marks;
  return marks || {};
}
function shortModelName(name, brand) {
  var nm = String(name == null ? '' : name);
  var mark = getBrandMarks(drawerHost)[brand] || {};
  var word = String(mark.word == null ? '' : mark.word);
  if (word && nm.toLowerCase().indexOf(word.toLowerCase()) === 0) {
    var rest = nm.slice(word.length).replace(/^[-_.\s]+/, '');
    if (rest) return rest;
  }
  return nm;
}
// 12px 品牌图标：认得出画内置 SVG，认不出退首字母方块（与安卓 BrandMark 一致）。
function modelMarkup(model) {
  var m = model || {};
  var brand = strValue(m, 'brand');
  var nm = strValue(m, 'model') || brand;
  if (!nm) return '';
  var mark = getBrandMarks(drawerHost)[brand] || getBrandMarks(drawerHost)[nm] || {};
  var svg = strValue(mark, 'svg');
  var box = mark.viewBox;
  if (svg && Array.isArray(box) && box.length === 4) {
    return '<span class="dsh-drawer-brand" aria-hidden="true">' +
      '<svg viewBox="' + box.join(' ') + '" width="12" height="12">' + svg + '</svg></span>';
  }
  var color = strValue(m, 'color');
  return '<span class="dsh-drawer-brand letter"' + (color ? ' style="color:' + escapeHtml(color) + '"' : '') +
    ' aria-hidden="true">' + escapeHtml(nm.charAt(0).toUpperCase()) + '</span>';
}

function sessionStateIcon(state) {
  var cls = 'dsh-drawer-state state-' + String(state || 'IDLE').toLowerCase();
  var inner = '';
  if (state === 'ASK') inner = '?';
  if (state === 'ERROR') inner = '×';
  return '<span class="' + cls + '" aria-label="' + escapeHtml(state) + '">' + inner + '</span>';
}

function taskState(status) {
  if (status === 'completed' || status === 'done') return 'done';
  if (status === 'in_progress' || status === 'active' || status === 'inProgress') return 'in_progress';
  if (status === 'ready') return 'ready';
  if (status === 'blocked') return 'blocked';
  if (status === 'paused') return 'paused';
  return 'pending';
}

function taskStateIcon(status) {
  return '<span class="dsh-drawer-live-dot dot-' + taskState(status) + '" aria-hidden="true"></span>';
}


// 平台图标：path 与缩放规则逐字照抄安卓 Glyphs.Platform（MAC_PATH / WIN_PATH）。
// 苹果 path 实际范围 x 4.9..19.1、y 0..21.6；Windows 是满格 0..24，缩 0.86 再下移 5%
// 才和苹果视觉重量一致。用 tight viewBox + preserveAspectRatio 复刻「按包围盒等比铺满」。
var PLATFORM_MAC_PATH =
  'M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014' +
  '-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039' +
  '1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 ' +
  '3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857' +
  '-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 ' +
  '1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805' +
  '-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701';
var PLATFORM_WIN_PATH =
  'M0 3.449L9.75 2.1v9.451H0m10.949-9.602L24 0v11.4H10.949M0 12.6h9.75v9.451L0 20.699' +
  'M10.949 12.6H24V24l-12.9-1.801';

function platformMarkup(platform) {
  var p = String(platform || '').toLowerCase();
  var kind = (p.indexOf('darwin') >= 0 || p.indexOf('mac') >= 0) ? 'mac'
    : (p.indexOf('win') >= 0) ? 'win' : 'box';
  var svgAttr = 'class="dsh-drawer-platform-icon" fill="currentColor" aria-hidden="true"';
  if (kind === 'mac') {
    // 苹果 path 的紧包围盒；fill 模式不带描边，与安卓 fillPaint 一致。
    return '<svg ' + svgAttr + ' viewBox="4.9 0 14.2 21.6" preserveAspectRatio="xMidYMid meet">' +
      '<path d="' + PLATFORM_MAC_PATH + '"/></svg>';
  }
  if (kind === 'win') {
    // 24 / 0.86 = 27.907 的框，居中后再下移 1.2/0.86 = 1.395。
    return '<svg ' + svgAttr + ' viewBox="-1.9535 -3.3485 27.907 27.907" preserveAspectRatio="xMidYMid meet">' +
      '<path d="' + PLATFORM_WIN_PATH + '"/></svg>';
  }
  // linux / unknown：描边方框，比果身矮一截（安卓 drawBox：inset 4.5、y 6..18、r 3、线宽 1.5）。
  return '<svg ' + svgAttr + ' viewBox="0 0 24 24" preserveAspectRatio="xMidYMid meet" fill="none" stroke="currentColor" stroke-width="1.5">' +
    '<rect x="4.5" y="6" width="15" height="12" rx="3"/></svg>';
}

function heartbeatMarkup(status, online) {
  var beats = status && Array.isArray(status.beat) ? status.beat.slice(-16) : [];
  while (beats.length < 16) beats.unshift(null);
  var cells = '';
  for (var i = 0; i < 16; i++) {
    var b = beats[i];
    var level = online === false ? 'down' : (b && b.level ? String(b.level).toLowerCase() : 'down');
    var cls = 'beat-' + (level === 'fast' || level === 'slow' ? level : 'down');
    cells += '<i class="' + cls + '"></i>';
  }
  return '<button type="button" class="dsh-drawer-beat" data-dsh-drawer-action="heartbeat" aria-label="' + dk('查看心跳诊断') + '">' + cells + '</button>';
}

function isGoalActive() {
  return !!(liveSnapshot && liveSnapshot.goal && liveSnapshot.goal.phase !== 'complete');
}

function goalRoundsText(goal) {
  if (!goal) return '';
  if (numValue(goal, 'maxRounds', 0) > 0) return String(goal.roundsStarted || 0) + '/' + goal.maxRounds;
  return String(goal.roundsStarted || 0);
}

function activeSessionsList(host, snap) {
  var out = [];
  var servers = (snap && snap.servers) || [];
  for (var i = 0; i < servers.length; i++) {
    var server = servers[i] || {};
    if (server.online === false) continue;
    var wsList = server.workspaces || [];
    for (var j = 0; j < wsList.length; j++) {
      var sessions = (wsList[j] || {}).sessions || [];
      for (var k = 0; k < sessions.length; k++) {
        var s = sessions[k] || {};
        if (s.blank) continue;
        var state = sessionState(host, s, server.id);
        var sid = strValue(s, 'id');
        var isCurrent = sid === currentSessionId(host) || sid === activeSessionId;
        // 当前会话不靠「看过没点过」留在进行中：人正看着它跑完，不需要再点一下确认。
        var engaged = seenAt[sid] > 0;
        var actioned = actionedAt[sid] >= numValue(s, 'updatedAt', 0) && numValue(s, 'updatedAt', 0) > 0;
        var pendingAck = !isCurrent && engaged && !actioned;
        if (state !== 'IDLE' || pendingAck) out.push({ serverId: server.id, platform: server.platform, session: s });
      }
    }
  }
  return out;
}

function signature(host) {
  var snap = dataOf(host);
  // 签名只含会改变列表结构的字段。status/心跳走 updateStatus 局部回填，
  // 折叠键是视图态、由折叠动作显式强制重画，都不进数据签名。at 每轮都变，也不进签名。
  var goal = liveSnapshot && liveSnapshot.goal
    ? [liveSnapshot.goal.phase || '', numValue(liveSnapshot.goal, 'roundsStarted', 0), numValue(liveSnapshot.goal, 'maxRounds', 0)]
    : null;
  return JSON.stringify([
    snap.servers || [], currentSessionId(host), goal
  ]);
}

function renderSessions(host, sessions, serverId, workspaceId) {
  var rows = '';
  for (var i = 0; i < sessions.length; i++) {
    var s = sessions[i] || {};
    var id = strValue(s, 'id');
    var current = currentSessionId(host);
    if (s.blank && id !== current && id !== activeSessionId) continue;
    var isCurrent = id === current || id === activeSessionId;
    var state = sessionState(host, s, serverId);
    var model = s.model || {};
    var brand = strValue(model, 'brand');
    var label = strValue(model, 'model') || brand;
    var classes = 'dsh-drawer-session state-' + state.toLowerCase() + (isCurrent ? ' is-current' : '') + (archiving[id] ? ' is-archiving' : '');
    rows += '<button type="button" class="' + classes + '" data-dsh-drawer-session="' + escapeHtml(id) + '"' +
      ' data-server-id="' + escapeHtml(serverId) + '" data-workspace-id="' + escapeHtml(workspaceId) + '"' +
      ' aria-current="' + (isCurrent ? 'true' : 'false') + '">' +
      sessionStateIcon(state) +
      '<span class="dsh-drawer-session-title">' + escapeHtml(sessionTitle(s)) + '</span>' +
      (label ? '<span class="dsh-drawer-model">' + modelMarkup(model) + '<span class="dsh-drawer-model-name">' + escapeHtml(shortModelName(label, brand)) + '</span></span>' : '') +
      (s.running === false && s.readOnly !== true ? '<span class="dsh-drawer-archive" data-dsh-drawer-archive="' + escapeHtml(id) + '" role="button" aria-label="' + dk('归档会话') + '">⌫</span>' : '') +
      '</button>';
  }
  return rows;
}
function renderWorkspaces(host, server, statusMap) {
  var serverId = server.id;
  var workspaces = server.workspaces || [];
  var html = '';
  for (var i = 0; i < workspaces.length; i++) {
    var ws = workspaces[i] || {};
    var sessions = ws.sessions || [];
    var folded = isFolded(host, serverId, ws.id);
    var title = ws.title || ws.path || ws.id || '';
    // Orca 调度是虚拟分组：不画新建会话加号，打开会话时不把虚拟 id 当宿主工作区传。
    var isOrca = ws.id === '__orca_orchestrated__';
    // 工作区行用 div 当容器而不是 button：加号是嵌套按钮，HTML 不允许按钮套按钮，
    // 浏览器会提前闭合外层 button，把加号挤到下一行（之前就是这个症状）。
    html += '<div class="dsh-drawer-workspace' + (isOrca ? ' is-orca' : '') + '">' +
      '<div class="dsh-drawer-workspace-head" role="button" tabindex="0" data-dsh-drawer-fold="' + escapeHtml(foldKey(serverId, ws.id)) + '"' +
      ' data-server-id="' + escapeHtml(serverId) + '" data-workspace-id="' + escapeHtml(ws.id) + '"' +
      ' aria-expanded="' + (folded ? 'false' : 'true') + '">' +
      '<span class="dsh-drawer-caret" aria-hidden="true">' + iconMarkup(folded ? 'caretRight' : 'caretDown') + '</span>' +
      '<span class="dsh-drawer-ws-title">' + escapeHtml(title) + '</span>' +
      (isOrca ? '' : '<button type="button" class="dsh-drawer-ws-plus" data-dsh-drawer-action="newSession" data-server-id="' + escapeHtml(serverId) + '" data-workspace-id="' + escapeHtml(ws.id) + '" aria-label="' + dk('新建会话') + '">' + iconMarkup('plus') + '</button>') +
      '</div>';
    if (!folded) html += renderSessions(host, sessions, serverId, isOrca ? '' : ws.id);
    html += '</div>';
  }
  return html;
}
function renderServer(host, server, statusMap) {
  var id = strValue(server, 'id');
  var serverKey = 'server:' + id;
  var serverFolded = drawerFoldedKeys.indexOf(serverKey) >= 0;
  var online = server.online !== false;
  var stale = server.stale === true;
  var classes = 'dsh-drawer-server' + (!online ? ' is-offline' : '') + (stale ? ' is-stale' : '');
  var platform = strValue(server, 'platform');
  var line = lineFor(host, server, statusMap);
  var status = (statusMap && statusMap[id]) || {};
  var errorText = strValue(server, 'error');
  var body = '<div class="dsh-drawer-server-body"' + (serverFolded ? ' hidden' : '') + '>' +
    ((!online && !dataOf(host).pending) ? '<p class="dsh-drawer-error">' + escapeHtml(errorText || dk('连不上')) + '</p>' : '') +
    renderWorkspaces(host, server, statusMap) + '</div>';
  return '<section class="' + classes + '" data-server-id="' + escapeHtml(id) + '">' +
    '<div class="dsh-drawer-server-head">' +
    '<button type="button" class="dsh-drawer-server-fold" data-dsh-drawer-server-fold="' + escapeHtml(id) + '" aria-expanded="' + (!serverFolded ? 'true' : 'false') + '">' +
    (serverFolded ? '▸' : '▾') + '</button>' +
    '<span class="dsh-drawer-platform">' + platformMarkup(platform) + '</span>' +
    '<span class="dsh-drawer-server-name">' + escapeHtml(server.name || id) + '</span>' +
    '<span class="dsh-drawer-line-note" data-line-for="' + escapeHtml(id) + '">' +
    '<span class="dsh-drawer-line-dot"></span><span class="dsh-drawer-line-text">' + escapeHtml(line) + '</span>' +
    heartbeatMarkup(status, online) + '</span>' +
    '</div>' + body + '</section>';
}

function renderActiveSection(host, snap) {
  var listed = activeSessionsList(host, snap);
  if (!listed.length) return '';
  // §7.2 waiting 优先排序：有 agent.waiting 的排前面，其余保持快照顺序。
  listed.sort(function (a, b) {
    var aw = agentWaitingFirst(a.session);
    var bw = agentWaitingFirst(b.session);
    return bw - aw;
  });
  var rows = '';
  var goal = isGoalActive() ? liveSnapshot.goal : null;
  for (var i = 0; i < listed.length; i++) {
    var item = listed[i];
    var s = item.session;
    var sid = strValue(s, 'id');
    var state = sessionState(host, s, item.serverId);
    var model = s.model || {};
    var modelLabel = strValue(model, 'model') || strValue(model, 'brand');
    var tasks = s.tasks || {};
    var agents = s.agents || {};
    var elapsed = '';
    var start = numValue(s, 'promptAt', 0) || numValue(s, 'updatedAt', 0);
    if (start > 0) {
      var secs = Math.max(0, Math.floor((Date.now() - start) / 1000));
      var mins = Math.floor(secs / 60);
      var hours = Math.floor(mins / 60);
      elapsed = hours > 0
        ? hours + ':' + String(mins % 60).padStart(2, '0') + ':' + String(secs % 60).padStart(2, '0')
        : String(mins).padStart(2, '0') + ':' + String(secs % 60).padStart(2, '0');
    }
    // 任务进度条要单独占一行、落在标题下面（安卓同行版式），不能挤在行尾。
    var barHtml = numValue(tasks, 'total', 0) > 0
      ? '<div class="dsh-drawer-active-bar">' +
        segmentBarMarkup(tasks.segments || [], tasks.total, tasks.completed, tasks.inProgress, 'segbar-active') +
        '</div>'
      : '';
    rows += '<div class="dsh-drawer-active-item">' +
      '<button type="button" class="dsh-drawer-active-row" data-dsh-drawer-session="' + escapeHtml(sid) + '" data-server-id="' + escapeHtml(item.serverId) + '">' +
      '<span class="dsh-drawer-platform">' + platformMarkup(item.platform) + '</span>' +
      sessionStateIcon(state) +
      '<span class="dsh-drawer-active-title">' + escapeHtml(sessionTitle(s)) + '</span>' +
      (goal && goal.sessionId === sid ? '<span class="dsh-drawer-goal-badge">' + iconMarkup('target') + escapeHtml(goalRoundsText(goal)) + '</span>' : '') +
      (numValue(agents, 'total', 0) > 0 ? '<span class="dsh-drawer-agent-badge">' + iconMarkup('team') + numValue(agents, 'working', 0) + '/' + numValue(agents, 'total', 0) + '</span>' : '') +
      (numValue(tasks, 'total', 0) > 0 ? '<span class="dsh-drawer-task-badge">' + iconMarkup('tasklist') + numValue(tasks, 'completed', 0) + '/' + numValue(tasks, 'total', 0) + '</span>' : '') +
      '<span class="dsh-drawer-active-clock">' + escapeHtml(elapsed) + '</span>' +
      (numValue(agents, 'total', 0) === 0 && modelLabel ? '<span class="dsh-drawer-model-mark">' + modelMarkup(model) + '</span>' : '') +
      '</button>' +
      barHtml +
      agentTreeMarkup(agents, sid) +
      '</div>';
  }
  return '<div class="dsh-drawer-active-box"><div class="dsh-drawer-active-list">' + rows + '</div></div>';
}

function agentWaitingFirst(session) {
  var rows = ((session && session.agents) || {}).rows || [];
  var n = 0;
  for (var i = 0; i < rows.length; i++) if (strValue(rows[i], 'waiting')) n++;
  return n;
}

function agentTreeMarkup(agents, sessionId) {
  var rows = (agents && agents.rows) || [];
  if (!rows.length) return '';
  rows = rows.slice().sort(function (a, b) {
    var aw = strValue(a, 'waiting') ? 1 : 0;
    var bw = strValue(b, 'waiting') ? 1 : 0;
    return bw - aw;
  });
  var out = '<div class="dsh-drawer-agent-tree">';
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i] || {};
    var waiting = strValue(row, 'waiting');
    out += '<button type="button" class="dsh-drawer-agent-tree-row" data-dsh-drawer-agent="' + escapeHtml(strValue(row, 'id')) + '" data-session-id="' + escapeHtml(sessionId) + '">' +
      '<span class="dsh-drawer-agent-elbow"></span>' +
      (waiting ? '<span class="dsh-drawer-state state-ask">?</span>' : '<span class="dsh-drawer-state state-running"></span>') +
      '<span class="dsh-drawer-agent-tree-label">' + escapeHtml(strValue(row, 'label')) + '</span>' +
      (waiting ? '<span class="dsh-drawer-agent-waiting">' + dk('等你回答') + '</span>' : '') +
      '</button>';
  }
  return out + '</div>';
}
function renderEmptyState(host, snap) {
  var servers = snap.servers || [];
  var pending = snap.pending === true;
  if (servers.length === 0 && pending) {
    var machines = fn(host, 'getMachines') ? call(host, 'getMachines') : [];
    if (!machines || !machines.length) {
      return '<div class="dsh-drawer-empty"><p class="dsh-drawer-empty-title">' + dk('还没有添加电脑') + '</p>' +
        '<button type="button" class="dsh-drawer-empty-btn" data-dsh-drawer-action="settings">' + dk('去设置添加电脑') + '</button></div>';
    }
    var skeletons = '';
    for (var m = 0; m < machines.length; m++) {
      skeletons += '<p class="dsh-drawer-skeleton">' + escapeHtml(machines[m].name || machines[m].id || dk('电脑')) + ' · ' + dk('正在读取会话…') + '</p>';
    }
    return '<div class="dsh-drawer-empty">' + skeletons + '</div>';
  }
  if (servers.length === 0 && !pending) {
    // 地址簿里已经有电脑、只是会话快照还没到：说「正在读取」，
    // 别说「还没有电脑」——用户明明刚在设置页看到两台。
    var known = fn(host, 'getMachines') ? (call(host, 'getMachines') || []) : [];
    if (known.length) {
      var skeleton = '';
      for (var k = 0; k < known.length; k++) {
        skeleton += '<p class="dsh-drawer-skeleton">' + escapeHtml(known[k].name || known[k].id || dk('电脑')) + ' · ' + dk('正在读取会话…') + '</p>';
      }
      return '<div class="dsh-drawer-empty">' + skeleton + '</div>';
    }
    return '<p class="dsh-drawer-empty-hint">' + dk('还没有电脑，去设置添加') + '</p>';
  }
  return '';
}
function renderFooter(host) {
  // 抽屉底部不再放「刷新 / 设置」：刷新在竖条、设置在竖条与底栏都有，
  // 这里再放一份就是三处重复入口。
  return '';
}

var railSig = '';
function renderRail(host) {
  if (!railRoot) return;
  var cap = caps(host);
  var version = call(host, 'getVersion') || '';
  // 竖条只有版本号与按钮组会变，没必要跟着会话列表每轮重建——
  // 重建会打断悬停/点击，也会让「按下去瞬间被替换」看起来像卡死。
  var sig = version + '|' + openState;
  if (sig === railSig && railRoot.childElementCount) return;
  railSig = sig;
  var actions = [
    ['single', dk('单窗口'), 'window'],
    ['split', dk('一键分屏'), 'split'],
    ['overview', dk('一键全览'), 'overview']
  ];
  var tools = ['<div class="dsh-drawer-rail-tools">'];
  for (var i = 0; i < actions.length; i++) {
    tools.push('<button type="button" class="dsh-drawer-rail-tool" data-dsh-drawer-layout="' + actions[i][0] + '" aria-label="' + actions[i][1] + '"><span class="dsh-drawer-tip">' + actions[i][1] + '</span>' + iconMarkup(actions[i][2]) + '</button>');
  }
  tools.push('</div><div class="dsh-drawer-rail-sep"></div><div class="dsh-drawer-rail-tools">');
  // 桌面无 mode 键；这里放主题、选色、设置。
  tools.push('<button type="button" class="dsh-drawer-rail-tool" data-dsh-drawer-action="theme" aria-label="' + dk('切换日夜主题') + '"><span class="dsh-drawer-tip">' + dk('切换日夜主题') + '</span>' + iconMarkup('theme') + '</button>');
  tools.push('<button type="button" class="dsh-drawer-rail-tool" data-dsh-drawer-action="chooseColor" aria-label="' + dk('选择主题色') + '"><span class="dsh-drawer-tip">' + dk('选择主题色') + '</span>' + iconMarkup('palette') + '</button>');
  tools.push('<button type="button" class="dsh-drawer-rail-tool" data-dsh-drawer-action="settings" aria-label="' + dk('设置') + '"><span class="dsh-drawer-tip">' + dk('设置') + '</span>' + iconMarkup('settings') + '</button>');
  tools.push('</div>');
  railRoot.innerHTML = appMark() + tools.join('') +
    (version ? '<button type="button" class="dsh-drawer-rail-version" data-dsh-drawer-action="update" aria-label="' + dk('检查更新') + '">' + escapeHtml(version) + '</button>' : '');
}

function renderIfChanged(force) {
  if (!mounted || !drawerRoot) return;
  var sig = signature(drawerHost);
  if (!force && sig === lastSignature) return;
  lastSignature = sig;
  var snap = dataOf(drawerHost);
  var statusMap = statusOf(drawerHost);
  var servers = snap.servers || [];
  var current = currentSessionId(drawerHost);
  var body = '<div class="dsh-drawer-head">' + dk('工作区') + '</div><div class="dsh-drawer-list">';
  if (servers.length === 0) {
    body += renderEmptyState(drawerHost, snap);
  }
  for (var i = 0; i < servers.length; i++) body += renderServer(drawerHost, servers[i] || {}, statusMap);
  body += '</div>' + renderActiveSection(drawerHost, snap) + renderFooter(drawerHost);
  drawerRoot.innerHTML = body;
  if (railRoot) renderRail(drawerHost);
}

function dispatchAction(host, action, el) {
  var serverId = el.getAttribute('data-server-id');
  var workspaceId = el.getAttribute('data-workspace-id');
  var sessionId = el.getAttribute('data-dsh-drawer-session') || el.getAttribute('data-dsh-drawer-archive');
  if (action === 'refresh') return call(host, 'refreshSessions');
  if (action === 'settings') return call(host, 'openSettings');
  if (action === 'theme') return call(host, 'setTheme');
  if (action === 'chooseColor') return call(host, 'chooseColor');
  if (action === 'update') return call(host, 'openUpdate');
  if (action === 'toggleSidebar') return call(host, 'toggleSidebar');
  if (action === 'toggleRightbar') return call(host, 'toggleRightbar');
  if (action === 'newSession') return call(host, 'newSession', serverId, workspaceId);
  if (action === 'archive') {
    if (fn(host, 'archiveSession')) {
      archiving[sessionId] = true;
      lastSignature = '';
      renderIfChanged(false);
      call(host, 'archiveSession', serverId, sessionId);
      if (typeof setTimeout === 'function') {
        setTimeout(function () {
          delete archiving[sessionId];
          lastSignature = '';
          renderIfChanged(false);
          if (fn(host, 'showToast')) call(host, 'showToast', dk('归档未生效，会话已恢复'));
        }, 8000);
      }
    }
    return undefined;
  }
  if (action === 'fold') {
    setFolded(host, serverId, workspaceId, !isFolded(host, serverId, workspaceId));
    lastSignature = '';
    return renderIfChanged(false);
  }
  if (action === 'foldServer') {
    var key = 'server:' + serverId;
    var at = drawerFoldedKeys.indexOf(key);
    if (at >= 0) drawerFoldedKeys.splice(at, 1); else drawerFoldedKeys.push(key);
    lastSignature = '';
    return renderIfChanged(false);
  }
  if (action === 'agent') {
    var agentId = el.getAttribute('data-dsh-drawer-agent');
    var parentSession = el.getAttribute('data-session-id');
    return call(host, 'openAgentSession', parentSession, agentId);
  }
  if (action === 'session') {
    seenAt[sessionId] = Date.now();
    // 桌面这份 actionedAt 之前只读不写，非当前会话点多少下都出不去进行中。
    // 与安卓 SessionLedger.markActioned 同口径：记下这轮会话的 updatedAt。
    var srvList = dataOf(host).servers || [];
    for (var si = 0; si < srvList.length; si++) {
      var wsList = (srvList[si] || {}).workspaces || [];
      for (var wi = 0; wi < wsList.length; wi++) {
        var rows = (wsList[wi] || {}).sessions || [];
        for (var ri = 0; ri < rows.length; ri++) {
          if (strValue(rows[ri], 'id') === sessionId) actionedAt[sessionId] = numValue(rows[ri], 'updatedAt', 0);
        }
      }
    }
    if (fn(host, 'markActioned')) call(host, 'markActioned', serverId, sessionId);
    // 已读状态不在数据签名里，必须强制重画一次，否则蓝点要等下一轮数据变化才消。
    lastSignature = '';
    renderIfChanged(false);
    if (fn(host, 'openSession')) return host.openSession(serverId, sessionId);
    return undefined;
  }
  if (action === 'layout') {
    var layout = el.getAttribute('data-dsh-drawer-layout');
    if (layout === 'single') return call(host, 'setSingleWindow');
    if (layout === 'split') return call(host, 'splitScreen');
    if (layout === 'overview') return call(host, 'overview');
    return undefined;
  }
  if (action === 'heartbeat') {
    var beatServerId = el.getAttribute('data-server-id') || (el.closest ? (el.closest('[data-server-id]') || {}).getAttribute ? el.closest('[data-server-id]').getAttribute('data-server-id') : '' : '');
    return call(host, 'showHeartbeat', beatServerId);
  }
  if (action === 'togglePanel') return setPanelOpen(!panelOpen);
  if (action === 'toggleDrawer') return setOpen(!openState);
  if (action === 'toggleOrientation') return call(host, 'toggleOrientation');
  if (action === 'goalPause' || action === 'goalEdit' || action === 'goalEnd') return call(host, 'handleGoalAction', action);
  if (action === 'closePanel') return setPanelOpen(false);
  if (action === 'timelineTab') {
    timelineSection = numValue({ v: el.getAttribute('data-tab') }, 'v', 0);
    renderPanel();
    return undefined;
  }
  if (action === 'chronicleTab') {
    chronicleFilter = numValue({ v: el.getAttribute('data-ctab') }, 'v', 0);
    renderPanel();
    return undefined;
  }
  if (action === 'toggleTree') {
    var tid = el.getAttribute('data-tree-id') || '';
    selectedTree = selectedTree === tid ? '' : tid;
    timelineSection = 0;
    renderPanel();
    return undefined;
  }
  if (action === 'toggleNode') {
    var nid = el.getAttribute('data-node-id') || '';
    var idx = collapsedTimelineNodes.indexOf(nid);
    if (idx >= 0) collapsedTimelineNodes.splice(idx, 1); else collapsedTimelineNodes.push(nid);
    renderPanel();
    return undefined;
  }
  if (action === 'toggleGoal') { goalExpanded = !goalExpanded; renderPanel(); return undefined; }
  if (action === 'toggleTeam') { teamShowAll = !teamShowAll; renderPanel(); return undefined; }
  return undefined;
}

function scheduleGestureTick() {
  if (!mounted || !drawerRoot) return;
  // 进行中区秒级计时：§7.2 收起停表。
  if (gestureTimer) return;
  gestureTimer = setInterval(function () {
    if (!mounted || !drawerRoot || !openState) {
      clearInterval(gestureTimer);
      gestureTimer = null;
      return;
    }
    var clocks = drawerRoot.querySelectorAll('.dsh-drawer-active-clock');
    if (!clocks.length) { clearInterval(gestureTimer); gestureTimer = null; return; }
  }, 1000);
}

function attachGestures(root) {
  if (!root) return;
  if (root.__dshGestures) return;
  root.__dshGestures = true;
  root.addEventListener('touchstart', function (e) {
    if (!e.touches || e.touches.length !== 1) { gesture = null; return; }
    var t = e.touches[0];
    gesture = { x: t.clientX, y: t.clientY, dx: 0, dy: 0, t: Date.now() };
  }, { passive: true });
  root.addEventListener('touchmove', function (e) {
    if (!gesture || !e.touches || e.touches.length !== 1) return;
    var t = e.touches[0];
    gesture.dx = t.clientX - gesture.x;
    gesture.dy = t.clientY - gesture.y;
    var row = e.target && e.target.closest ? e.target.closest('.dsh-drawer-session') : null;
    if (row && !row.classList.contains('is-running')) {
      lastGestureRow = row;
      var shift = Math.min(96, Math.max(-96, Math.min(0, gesture.dx)));
      row.style.transform = 'translateX(' + shift + 'px)';
    }
  }, { passive: true });
  root.addEventListener('touchend', function () {
    if (!gesture) return;
    var g = gesture;
    gesture = null;
    var dt = Math.max(1, Date.now() - g.t);
    var v = Math.abs(g.dx) / dt * 1000;
    var w = root.getBoundingClientRect ? root.getBoundingClientRect().width : 300;
    // 横向开合：slop 24，速度 800px/s 或位移超过 35% 宽，160ms 动画由 CSS 负责。
    if (Math.abs(g.dx) > 24 && (v > 800 || Math.abs(g.dx) > w * 0.35)) {
      setOpen(g.dx > 0);
      return;
    }
    var row = document.elementFromPoint ? null : null;
    // 下拉刷新：dy>24 且纵向为主；过 56 触发，上限 96 已在 touchmove 限制。
    if (g.dy > 56 && g.dy > Math.abs(g.dx)) {
      call(drawerHost, 'refreshSessions');
      return;
    }
    // 右滑归档：slop 10 / 触发 24 / 上限 96，running 不给归档。
    if (g.dx < -24 && Math.abs(g.dx) > Math.abs(g.dy)) {
      var el = lastGestureRow || null;
      if (el && !el.classList.contains('is-running')) {
        dispatchAction(drawerHost, 'archive', el);
      }
    }
    lastGestureRow = null;
  });
}

var gestureTimer = null;
var lastGestureRow = null;

// 长按会话行露出归档图标（安卓同款）：按下 500ms 给该行加 is-armed。
var armTimer = null;
function rootPointerDown(event) {
  var row = event.target && event.target.closest ? event.target.closest('.dsh-drawer-session') : null;
  if (!row) return;
  clearTimeout(armTimer);
  armTimer = setTimeout(function () {
    var prev = drawerRoot && drawerRoot.querySelector('.dsh-drawer-session.is-armed');
    if (prev && prev !== row) prev.classList.remove('is-armed');
    row.classList.add('is-armed');
  }, 500);
}
function rootPointerUp() {
  clearTimeout(armTimer);
  armTimer = null;
}

function rootClick(event) {
  var target = event.target;
  // 某些 WebView/自动化点击会把 target 落在文本节点（nodeType 3）上，它没有 closest()。
  // 回退到父元素，否则整个事件委托静默失效——按钮看着能点但什么都不做。
  if (target && target.nodeType === 3) target = target.parentElement;
  var archive = target && target.closest ? target.closest('[data-dsh-drawer-archive]') : null;
  if (archive && event) { event.stopPropagation && event.stopPropagation(); return dispatchAction(drawerHost, 'archive', archive); }
  var el = target && target.closest ? target.closest('[data-dsh-drawer-fold],[data-dsh-drawer-server-fold],[data-dsh-drawer-session],[data-dsh-drawer-action],[data-dsh-drawer-layout],[data-tab],[data-ctab],[data-tree-id],[data-node-id]') : null;
  if (!el) return;
  var action = el.hasAttribute('data-dsh-drawer-fold') ? 'fold'
    : el.hasAttribute('data-dsh-drawer-server-fold') ? 'foldServer'
    : el.hasAttribute('data-dsh-drawer-session') ? 'session'
    : el.hasAttribute('data-dsh-drawer-layout') ? 'layout'
    : el.hasAttribute('data-ctab') ? 'chronicleTab'
    : el.hasAttribute('data-tab') ? 'timelineTab'
    : el.hasAttribute('data-tree-id') ? 'toggleTree'
    : el.hasAttribute('data-node-id') ? 'toggleNode'
    : el.getAttribute('data-dsh-drawer-action');
  dispatchAction(drawerHost, action, el);
}


function viewedTimeline() {
  var tl = liveSnapshot && liveSnapshot.timeline;
  if (!tl) return null;
  var activeTree = null;
  for (var a = 0; a < (tl.trees || []).length; a++) {
    if ((tl.trees[a] || {}).active === true) { activeTree = tl.trees[a]; break; }
  }
  if (!selectedTree) return activeTree ? {
    enabled: activeTree.enabled, activeTreeId: activeTree.activeTreeId, activeTreeTitle: activeTree.activeTreeTitle,
    total: activeTree.total, completed: activeTree.completed, inProgress: activeTree.inProgress,
    reportCount: tl.reportCount, items: activeTree.items || [], nodes: activeTree.nodes || [],
    segments: activeTree.segments || [], reports: tl.reports || [], trees: tl.trees || [], chronicle: tl.chronicle
  } : tl;
  var tree = null;
  for (var i = 0; i < (tl.trees || []).length; i++) {
    if ((tl.trees[i] || {}).activeTreeId === selectedTree) { tree = tl.trees[i]; break; }
  }
  if (!tree) return tl;
  return {
    enabled: tree.enabled, activeTreeId: tree.activeTreeId, activeTreeTitle: tree.activeTreeTitle,
    total: tree.total, completed: tree.completed, inProgress: tree.inProgress,
    reportCount: tl.reportCount, items: tree.items || [], nodes: tree.nodes || [],
    segments: tree.segments || [], reports: tl.reports || [], trees: tl.trees || [], chronicle: tl.chronicle
  };
}

function timelineCardMarkup() {
  var tl = viewedTimeline() || { total: 0, completed: 0, items: [], nodes: [], reports: [], trees: [], segments: [], activeTreeTitle: '' };
  var reports = tl.reports || [];
  var trees = tl.trees || [];
  var tabs = '<div class="dsh-drawer-tabs">' +
    '<button type="button" class="dsh-drawer-tab' + (timelineSection === 0 ? ' on' : '') + '" data-tab="0">' + dk('任务 ') + (tl.completed || 0) + '/' + (tl.total || 0) + '</button>' +
    '<button type="button" class="dsh-drawer-tab' + (timelineSection === 1 ? ' on' : '') + '" data-tab="1">' + dk('全部脉络 ') + ((tl.chronicle && tl.chronicle.all.counts.all) || 0) + '</button>' +
    (trees.length > 1 ? '<button type="button" class="dsh-drawer-tab' + (timelineSection === 2 ? ' on' : '') + '" data-tab="2">' + dk('树 ') + trees.length + '</button>' : '') +
    '</div>';
  var body = '';
  var section = timelineSection === 2 && trees.length <= 1 ? 0 : timelineSection;
  if (section === 1) {
    var cv = tl.chronicle || {};
    var cviews = [cv.all || {}, cv.reports || {}, cv.milestones || {}, cv.discussions || {}];
    var c = cviews[chronicleFilter] || cviews[0];
    var cc = c.counts || {};
    var ctabs = '<div class="dsh-drawer-tabs">' +
      '<button type="button" class="dsh-drawer-tab' + (chronicleFilter === 0 ? ' on' : '') + '" data-ctab="0">' + dk('全部脉络 ') + (cc.all || 0) + '</button>' +
      '<button type="button" class="dsh-drawer-tab' + (chronicleFilter === 1 ? ' on' : '') + '" data-ctab="1">' + dk('周期报告 ') + (cc.reports || 0) + '</button>' +
      '<button type="button" class="dsh-drawer-tab' + (chronicleFilter === 2 ? ' on' : '') + '" data-ctab="2">' + dk('任务演进 ') + (cc.milestones || 0) + '</button>' +
      '<button type="button" class="dsh-drawer-tab' + (chronicleFilter === 3 ? ' on' : '') + '" data-ctab="3">' + dk('讨论 ') + (cc.discussions || 0) + '</button>' +
      '</div>';
    var entries = c.entries || [];
    if (!entries.length) body = ctabs + '<p class="dsh-drawer-live-empty">' + dk('这段时间还没有报告') + '</p>';
    else {
      for (var ci = 0; ci < entries.length; ci++) {
        var e = entries[ci] || {};
        if (e.gapAfterMs > 0) body += '<div class="dsh-drawer-live-row dsh-drawer-mono">' + dk('休止 ') + durText(e.gapAfterMs) + '</div>';
        var mark = e.kind === 'report' ? 'L' + (e.level || 0) : e.kind === 'milestone' ? '↑' : '?';
        var meta = '';
        var lines = [];
        if (e.kind === 'report') {
          var span = e.windowStart > 0 && e.windowEnd > e.windowStart ? hhmm(e.windowStart) + '–' + hhmm(e.windowEnd) : hhmm(e.windowEnd);
          var src = e.source === 'no-activity' ? dk('空闲') : dk('工具 ') + (e.toolCount || 0);
          meta = span + ' · ' + src + ' · ' + durText(e.workMs > 0 ? e.workMs : Math.max(0, e.windowEnd - e.windowStart));
          lines = (e.progress || []).slice(0, 2);
          if ((e.userActions || []).length) lines.push(dk('待操作') + ' · ' + e.userActions[0]);
          if ((e.uncertainties || []).length) lines.push(dk('待定') + ' · ' + e.uncertainties[0]);
        } else if (e.kind === 'milestone') {
          meta = e.taskTitle + ' · ' + (e.eventCount || 0);
          lines = [dk('推进 ') + (e.eventCount || 0) + dk(' 项任务')];
        } else {
          meta = hhmm(e.at);
          lines = [e.discussionText || ''];
          if (!e.answered) lines.push(dk('待操作'));
        }
        body += '<div class="dsh-drawer-live-row"><span class="dsh-drawer-report-level">' + escapeHtml(mark) + '</span>' +
          '<span class="dsh-drawer-live-text"><span class="dsh-drawer-mono">' + escapeHtml(meta) + '</span>' +
          lines.map(function (ln) { return ln ? '<span>' + escapeHtml(ln) + '</span>' : ''; }).join('') + '</span></div>';
      }
    }
    body = ctabs + body;
  } else if (section === 2) {
    for (var t = 0; t < trees.length; t++) {
      var tree = trees[t] || {};
      var active = tree.active === true;
      var selected = selectedTree === tree.activeTreeId;
      body += '<button type="button" class="dsh-drawer-tree-row' + (selected ? ' selected' : '') + '" data-tree-id="' + escapeHtml(tree.activeTreeId) + '">' +
        '<span class="dsh-drawer-tree-mark">' + (active ? '◉' : '○') + '</span>' +
        '<span class="dsh-drawer-live-text"><span>' + escapeHtml(tree.activeTreeTitle || tree.activeTreeId) + '</span>' +
        '<span class="dsh-drawer-mono">' + (tree.completed || 0) + '/' + (tree.total || 0) + (active ? dk(' · 活动') : '') + '</span></span></button>';
    }
  } else {
    body = segmentBarMarkup(tl.segments, tl.total, tl.completed, tl.inProgress);
    var nodes = tl.nodes || [];
    if (nodes.length) {
      body += renderTimelineNodes(nodes, '', 0);
    } else {
      var items = tl.items || [];
      if (!items.length) body += '<p class="dsh-drawer-live-empty">' + dk('活动树还没有叶子任务') + '</p>';
      for (var k = 0; k < items.length; k++) body += timelineRowMarkup(items[k] || {});
    }
  }
  return liveCard(dk('时间线'), tl.activeTreeTitle || '', tabs) + body + '</div>';
}

function renderTimelineNodes(nodes, parent, depth) {
  var out = '';
  var levels = Math.min(depth, 4);
  for (var i = 0; i < nodes.length; i++) {
    var node = nodes[i] || {};
    if ((node.parent || '') !== parent) continue;
    var indent = levels * 14;
    if (node.group) {
      var collapsed = collapsedTimelineNodes.indexOf(node.id) >= 0;
      out += '<div class="dsh-drawer-tree-group" style="padding-left:' + indent + 'px" data-node-id="' + escapeHtml(node.id) + '">' +
        '<span class="dsh-drawer-caret">' + (collapsed ? '▸' : '▾') + '</span>' +
        taskStateIcon(node.status) +
        '<span class="dsh-drawer-live-text"><span>' + escapeHtml(node.title) + '</span></span>' +
        '<span class="dsh-drawer-mono">' + escapeHtml(rowPercent(node)) + '</span></div>';
      if (!collapsed) out += renderTimelineNodes(nodes, node.id, depth + 1);
    } else {
      var cls = 'dsh-drawer-tree-leaf' + (levels ? ' has-lines' : '');
      out += '<div class="' + cls + '" style="margin-left:' + indent + 'px">' + timelineRowMarkup(node) + '</div>';
    }
  }
  return out;
}

function timelineRowMarkup(item) {
  var state = taskState(item.status);
  var done = state === 'done';
  var detail = strValue(item, 'details') || strValue(item, 'note');
  var side = '';
  if (state !== 'done') {
    var label = state === 'in_progress' ? dk('进行中') : state === 'blocked' ? dk('受阻') : state === 'ready' ? dk('就绪') : '';
    if (label) side += '<span class="dsh-drawer-live-side">' + label + '</span>';
  }
  side += '<span class="dsh-drawer-live-side">' + escapeHtml(rowPercent(item)) + '</span>';
  if (item.priority === 'P0' || item.priority === 'P1') side += '<span class="dsh-drawer-prio' + (item.priority === 'P0' ? ' p0' : '') + '">' + item.priority + '</span>';
  return '<div class="dsh-drawer-live-row state-' + state + '">' + taskStateIcon(item.status) +
    '<span class="dsh-drawer-live-text"><span class="' + (done ? 'done-text' : '') + '">' + escapeHtml(item.title) + '</span>' +
    (detail ? '<span class="dsh-drawer-live-detail">' + escapeHtml(detail) + '</span>' : '') + '</span>' + side + '</div>';
}

function liveCard(title, note, extra) {
  return '<article class="dsh-drawer-live-card"><div class="dsh-drawer-live-card-head">' +
    '<span class="dsh-drawer-live-card-title">' + escapeHtml(title) + '</span>' +
    (extra || '') +
    (note ? '<span class="dsh-drawer-live-card-note">' + escapeHtml(note) + '</span>' : '') +
    '</div><div class="dsh-drawer-live-card-body">';
}

function goalCardMarkup(goal) {
  var titles = { paused: dk('已暂停的目标'), blocked: dk('受阻的目标'), complete: dk('已完成的目标') };
  var title = titles[goal.phase] || dk('进行中的目标');
  var phases = { paused: dk('已暂停'), blocked: dk('受阻'), complete: dk('已完成') };
  var phase = phases[goal.phase] || dk('进行中');
  var note = phase + dk(' · 更新于 ') + hhmm(goal.updatedAt) + ' · ' +
    (numValue(goal, 'maxRounds', 0) > 0 ? dk('第 ') + goal.roundsStarted + '/' + goal.maxRounds + dk(' 轮') : goal.roundsStarted + dk(' 轮'));
  var icons = '<span class="dsh-drawer-goal-icons">' +
    '<button type="button" aria-label="' + dk('暂停') + '" data-dsh-drawer-action="goalPause">Ⅱ</button>' +
    '<button type="button" aria-label="' + dk('编辑') + '" data-dsh-drawer-action="goalEdit">✎</button>' +
    '<button type="button" aria-label="' + dk('结束') + '" data-dsh-drawer-action="goalEnd">⌫</button></span>';
  var body = '<p class="dsh-drawer-goal-obj' + (goalExpanded ? ' expanded' : '') + '" data-dsh-drawer-action="toggleGoal">' + escapeHtml(goal.objective) + '</p>';
  if (goal.blockedReason) body += '<p class="dsh-drawer-goal-blocked">' + dk('等：') + escapeHtml(goal.blockedReason.slice(0, 60)) + '</p>';
  return liveCard(title, note, icons) + body + '</div>';
}

function tasksCardMarkup(live) {
  var total = numValue(live, 'todoTotal', 0);
  var completed = numValue(live, 'todoCompleted', 0);
  var inProgress = numValue(live, 'todoInProgress', 0);
  var pending = Math.max(0, total - completed - inProgress);
  var note = (completed ? completed + dk(' 完成') : '') + (completed && inProgress ? ' · ' : '') + (inProgress ? inProgress + dk(' 进行') : '') + ((completed || inProgress) && pending ? ' · ' : '') + (pending ? pending + dk(' 待') : '');
  var body = segmentBarMarkup(live.todoSegments, total, completed, inProgress);
  var items = live.todoItems || [];
  for (var i = 0; i < items.length; i++) body += timelineRowMarkup({ title: items[i].content, status: items[i].status });
  return liveCard(dk('任务'), note) + body + '</div>';
}

function teamCardMarkup(live) {
  var members = live.agents || [];
  var note = (live.agentTotal || 0) + dk(' 位 · ') + (live.agentRunning || 0) + dk(' 在跑');
  var running = members.filter(function (m) { return m.running; });
  var shown = teamShowAll ? members : (running.length ? running : members.slice(0, 4));
  var body = '';
  for (var i = 0; i < shown.length; i++) {
    var m = shown[i] || {};
    body += '<div class="dsh-drawer-member' + (m.running ? ' run' : '') + '">' +
      '<i class="dsh-drawer-member-dot"></i><span class="dsh-drawer-member-who">' + escapeHtml(m.label) + '</span>' +
      '<span class="dsh-drawer-mono">' + escapeHtml(elapsedText(m.activeMs)) + '</span>' +
      (m.tokens != null ? '<span class="dsh-drawer-mono">' + escapeHtml(formatWan(m.tokens)) + '</span>' : '') + '</div>';
  }
  if (!shown.length) body = '<p class="dsh-drawer-live-empty">' + dk('当前没有在跑的子代理') + '</p>';
  if (members.length > shown.length) body += '<p class="dsh-drawer-live-empty">' + (teamShowAll ? dk('点卡片收起') : dk('还有 ') + (members.length - shown.length) + dk(' 位 · 点卡片看全部')) + '</p>';
  return liveCard(dk('智能体团队'), note) + body + '</div>';
}

function teamTasksCardMarkup(team) {
  var total = numValue(team, 'total', 0);
  var open = numValue(team, 'open', 0);
  var body = '';
  var tasks = team.tasks || [];
  if (!tasks.length) body = '<p class="dsh-drawer-live-empty">' + dk('没有共享任务') + '</p>';
  for (var i = 0; i < tasks.length; i++) {
    var task = tasks[i] || {};
    var done = task.status === 'completed';
    var now = task.status === 'in_progress';
    var blocked = task.status === 'pending' && task.blockedBy > 0;
    var side = done ? '' : now ? (task.ownerName || dk('进行中')) : blocked ? dk('等 ') + task.blockedBy + dk(' 个前置') : task.ready ? dk('就绪') : dk('待处理');
    body += '<div class="dsh-drawer-live-row state-' + (done ? 'done' : now ? 'in_progress' : blocked ? 'blocked' : 'ready') + '">' +
      taskStateIcon(task.status) +
      '<span class="dsh-drawer-live-text"><span class="' + (done ? 'done-text' : '') + '">' + escapeHtml(task.subject || task.id) + '</span></span>' +
      (side ? '<span class="dsh-drawer-live-side">' + escapeHtml(side) + '</span>' : '') + '</div>';
  }
  return liveCard(dk('共享任务'), total + dk(' 条 · ') + open + dk(' 未完成')) + body + '</div>';
}

function liveCardsMarkup() {
  var live = liveSnapshot;
  if (!live) return '<article class="dsh-drawer-live-card"><p class="dsh-drawer-live-empty">' + dk('这一刻没有清单') + '</p></article>';
  var html = '';
  if (live.goal) html += goalCardMarkup(live.goal);
  var tl = live.timeline || {};
  if ((tl.total > 0 || (tl.reports || []).length > 0) && timelineSection >= 0) html += timelineCardMarkup();
  if (numValue(live, 'todoTotal', 0) > 0) html += tasksCardMarkup(live);
  if (numValue(live, 'agentTotal', 0) > 0) html += teamCardMarkup(live);
  var team = live.team || {};
  if (team.enabled && numValue(team, 'total', 0) > 0) html += teamTasksCardMarkup(team);
  if (!html) html = '<article class="dsh-drawer-live-card"><p class="dsh-drawer-live-empty">' + dk('这一刻没有清单') + '</p></article>';
  return html;
}

function renderPanel() {
  if (!panelRoot) {
    panelRoot = findRoot(PANEL_ROOTS, '[data-pocket-live-panel]');
    if (!panelRoot) return;
  }
  panelRoot.innerHTML = '<div class="dsh-drawer-panel-scrim" data-dsh-drawer-action="closePanel"></div>' +
    '<section class="dsh-drawer-panel" aria-label="' + dk('任务与目标浮窗') + '"><div class="dsh-drawer-panel-grab"><i></i></div>' +
    '<div class="dsh-drawer-panel-cards">' + liveCardsMarkup() + '</div></section>';
  panelRoot.classList.toggle('is-open', panelOpen);
}

var panelAnimationSeq = 0;
function setPanelOpen(open) {
  panelAnimationSeq++;
  var seq = panelAnimationSeq;
  if (typeof setTimeout === 'function') {
    // 旧回调作废：只执行新序号对应的状态（§8.3）。
    setTimeout(function () { if (seq !== panelAnimationSeq) return; }, 0);
  }
  panelOpen = !!open;
  if (panelRoot) panelRoot.classList.toggle('is-open', panelOpen);
  if (footRoot) footRoot.classList.toggle('is-open', panelOpen);
  if (fn(drawerHost, 'setPanelOpen')) call(drawerHost, 'setPanelOpen', panelOpen);
}

function renderFoot() {
  if (!footRoot) {
    footRoot = findRoot(FOOT_ROOTS, '[data-pocket-footbar]');
    if (!footRoot) return;
  }
  var live = liveSnapshot;
  var activeCount = 0;
  if (mounted) {
    var listed = activeSessionsList(drawerHost, dataOf(drawerHost));
    activeCount = listed.length;
  }
  var useTimeline = !!(live && live.timeline && (live.timeline.total > 0 || live.timeline.reports.length > 0 || live.timeline.trees.length > 0));
  var task = live && (useTimeline ? live.timeline : live);
  var segs = null;
  if (useTimeline) {
    segs = live.timeline.segments;
    if (!segs || !segs.length) {
      for (var ti = 0; ti < (live.timeline.trees || []).length; ti++) {
        var tr = live.timeline.trees[ti] || {};
        if (tr.active === true && tr.segments && tr.segments.length) { segs = tr.segments; break; }
      }
    }
    if (!segs || !segs.length) segs = live.todoSegments;
  } else {
    segs = live && live.todoSegments;
  }
  var total = task ? numValue(task, 'total', 0) || (useTimeline ? (segs && segs.length ? segs.length : numValue(live && live.todoSegments, 'length', 0)) : numValue(task, 'todoTotal', 0)) : 0;
  footRoot.innerHTML = segmentBarMarkup(segs, total,
      task ? numValue(task, 'completed', 0) : 0, task ? numValue(task, 'inProgress', 0) : 0, 'segbar-foot') +
    '<div class="dsh-drawer-footbar-row">' +
    '<button type="button" class="dsh-drawer-gear" data-dsh-drawer-action="toggleDrawer" aria-label="' + dk('工作区') + '" title="' + dk('工作区') + '">' + BAR_ICONS.drawer + '</button>' +
    (activeCount > 0 ? '<span class="dsh-drawer-active-num">' + activeCount + '</span>' : '') +
    '<button type="button" class="dsh-drawer-gear" data-dsh-drawer-action="toggleSidebar" aria-label="' + dk('侧边栏') + '" title="' + dk('侧边栏') + '">' + BAR_ICONS.menu + '</button>' +
    '<span class="dsh-drawer-grow"></span>' +
    '<button type="button" class="dsh-drawer-capsule" data-dsh-drawer-action="togglePanel" aria-expanded="' + (panelOpen ? 'true' : 'false') + '">' +
    (live && (live.timeline || {}).activeTreeTitle ? '<span class="dsh-drawer-capsule-title">' + escapeHtml(live.timeline.activeTreeTitle) + '</span>' : '') +
    '<span class="dsh-drawer-capsule-counts">' +
    (isGoalActive() ? '<span class="dsh-drawer-goal-glyph">◎ ' + escapeHtml(goalRoundsText(live.goal)) + '</span>' : '') +
    (total > 0 ? '<span class="dsh-drawer-capsule-todo">' + ((live && live.timeline && live.timeline.total > 0) ? dk('时间线 ') : dk('任务 ')) + (numValue(task, 'completed', 0) || 0) + '/' + total + '</span>' : '') +
    (live && numValue(live, 'agentTotal', 0) > 0 ? '<span class="dsh-drawer-capsule-agent">' + dk('子代理 ') + numValue(live, 'agentRunning', 0) + '/' + numValue(live, 'agentTotal', 0) + '</span>' : '') +
    '</span></button>' +
    '<span class="dsh-drawer-grow"></span>' +
    '<button type="button" class="dsh-drawer-gear" data-dsh-drawer-action="toggleRightbar" aria-label="' + dk('右侧栏') + '" title="' + dk('右侧栏') + '">' + BAR_ICONS.panel + '</button>' +
    '</div>';
  footRoot.classList.toggle('is-open', panelOpen);
}

function renderLive() {
  // 底栏是常驻 UI，不能因为没有 LIVE 投影就整条不画——桌面本地页本来就没有
  // LIVE 同源数据源（adapter.getLive 返回 null），那样底栏会永远空白、工作区键
  // 与胶囊都点不到。用空快照照常画底栏；浮窗没有数据时保持关闭即可。
  // 三段各自兜异常：远程页数据形状与本地页不完全一致，任何一段抛错都不该
  // 把另外两段（尤其底栏与竖条）一起带走。
  try { renderFoot(); } catch (e) { if (typeof console !== 'undefined') console.warn('[drawer] 底栏渲染失败', e); }
  try { if (liveSnapshot) renderPanel(); } catch (e2) { if (typeof console !== 'undefined') console.warn('[drawer] 浮窗渲染失败', e2); }
  try { if (mounted) renderIfChanged(true); } catch (e3) { if (typeof console !== 'undefined') console.warn('[drawer] 列表渲染失败', e3); }
}

function updateLive(snapshot) {
  // null 表示当前会话读不到 LIVE（或还没点开会话）：清空旧胶囊，别把上一会话的数字留在这一会话。
  if (snapshot === null || snapshot === undefined || snapshot === '') {
    liveSnapshot = null;
    lastLiveSig = '';
    renderLive();
    return;
  }
  var parsed = parseLiveSnapshot(snapshot);
  if (!parsed) return;
  liveSnapshot = parsed;
  lastLiveSig = JSON.stringify(parsed);
  renderLive();
}

function setGoal(goal) {
  if (!liveSnapshot) liveSnapshot = parseLiveSnapshot({});
  liveSnapshot.goal = normalizeGoal(goal);
  renderLive();
}

function updateStatus(statusMap) {
  if (!drawerHost || !drawerRoot || !statusMap || typeof statusMap !== 'object') return;
  var sig = JSON.stringify(statusMap);
  if (sig === lastStatusSig) return;
  lastStatusSig = sig;
  var statusNodes = drawerRoot.querySelectorAll('[data-line-for]');
  for (var i = 0; i < statusNodes.length; i++) {
    var node = statusNodes[i];
    var id = node.getAttribute('data-line-for');
    var status = statusMap[id] || {};
    var text = status.lineLabel || status.channel || '';
    if (status.switching) text = dk('切换中');
    else if (status.ms) text += ' ' + status.ms + 'ms';
    var textNode = node.querySelector('.dsh-drawer-line-text');
    if (textNode) textNode.textContent = text;
    var beatNode = node.querySelector('.dsh-drawer-beat');
    if (beatNode) {
      var parent = beatNode.parentNode;
      var fresh = document.createElement('button');
      fresh.type = 'button';
      fresh.className = 'dsh-drawer-beat';
      fresh.setAttribute('data-dsh-drawer-action', 'heartbeat');
      fresh.setAttribute('aria-label', dk('查看心跳诊断'));
      fresh.innerHTML = heartbeatMarkup(status, status.online !== false).replace(/^<button[^>]*>|<\/button>$/g, '');
      if (parent && parent.replaceChild) parent.replaceChild(fresh, beatNode);
    }
  }
}

function findRoot(selectors, hint) {
  for (var i = 0; i < selectors.length; i++) {
    var el = document.querySelector(selectors[i]);
    if (el) return el;
  }
  if (hint) {
    var byHint = document.querySelector(hint);
    if (byHint) return byHint;
  }
  return null;
}

function mount(adapter, root) {
  if (!adapter || typeof adapter !== 'object') throw new TypeError('drawer.mount 需要 adapter');
  if (drawerRoot) rootClickRemove();
  drawerHost = adapter;
  drawerRoot = root || findRoot(DRAWER_ROOTS, '[data-pocket-drawer]');
  railRoot = findRoot(RAIL_ROOTS, '[data-pocket-rail]');
  footRoot = findRoot(FOOT_ROOTS, '[data-pocket-footbar]');
  panelRoot = findRoot(PANEL_ROOTS, '[data-pocket-live-panel]');
  if (!footRoot) footRoot = findRoot(FOOT_ROOTS, '[data-pocket-footbar]');
  if (!panelRoot) panelRoot = findRoot(PANEL_ROOTS, '[data-pocket-live-panel]');
  if (!drawerRoot) {
    drawerRoot = document.createElement('aside');
    drawerRoot.className = 'dsh-drawer-root';
    drawerRoot.setAttribute('data-pocket-drawer', '');
    (document.body || document.documentElement).appendChild(drawerRoot);
  }
  if (!panelRoot) {
    panelRoot = document.createElement('div');
    panelRoot.className = 'dsh-drawer-live-layer';
    panelRoot.setAttribute('data-pocket-live-panel', '');
    (document.body || document.documentElement).appendChild(panelRoot);
  }
  var roots = [drawerRoot, railRoot, footRoot, panelRoot].filter(Boolean);
  // 点击委托挂在 document 上而不是各个根节点：竖条/底栏的 innerHTML 会被每次渲染重建，
  // 挂在根节点上时，重建窗口内的点击会落空，用户感觉「用着用着工具条完全没反应」。
  // 挂 document 后即便根节点被替换，事件依然能命中。
  if (!document.__dshDrawerClickBound) {
    document.addEventListener('click', rootClick);
    document.__dshDrawerClickBound = true;
  }
  for (var i = 0; i < roots.length; i++) {
    roots[i].removeEventListener('click', rootClick);
    roots[i].removeEventListener('pointerdown', rootPointerDown);
    roots[i].addEventListener('pointerdown', rootPointerDown);
    roots[i].removeEventListener('pointerup', rootPointerUp);
    roots[i].addEventListener('pointerup', rootPointerUp);
    roots[i].removeEventListener('pointercancel', rootPointerUp);
    roots[i].addEventListener('pointercancel', rootPointerUp);
  }
  drawerRoot.classList.add('dsh-drawer-root');
  attachGestures(drawerRoot);
  scheduleGestureTick();
  if (railRoot) railRoot.classList.add('dsh-drawer-rail');
  panelRoot.classList.add('dsh-drawer-live-layer');
  mounted = true;
  var initialGetter = fn(drawerHost, 'getInitialOpen');
  openState = initialGetter ? (initialGetter.call(drawerHost) !== false) : true;
  lastSignature = '';
  lastStatusSig = '';
  readFolded(drawerHost);
  // 列表渲染失败不能让整条壳挂掉：底栏与竖条还要画出来，用户至少能开合与切电脑。
  try { renderIfChanged(true); } catch (e) { if (typeof console !== 'undefined') console.warn('[drawer] 首次列表渲染失败', e); }
  if (openState === true) {
    drawerRoot.classList.add('is-open');
    // index.html 的 <aside id="drawer" hidden> 初始带 hidden；只加 is-open 类时
    // 浏览器原生 [hidden]{display:none} 仍生效，抽屉实际不可见（表现为默认收起）。
    if (drawerRoot.hasAttribute('hidden')) drawerRoot.removeAttribute('hidden');
    var openFn = fn(drawerHost, 'setDrawerOpen');
    if (openFn) { syncingCollapse = true; try { openFn.call(drawerHost, true); } finally { syncingCollapse = false; } }
  }
  renderLive();
  return api;
}

function rootClickRemove() {
  if (drawerRoot) {
    drawerRoot.removeEventListener('click', rootClick);
    drawerRoot.innerHTML = '';
  }
  var roots = [railRoot, footRoot, panelRoot].filter(Boolean);
  for (var i = 0; i < roots.length; i++) {
    roots[i].removeEventListener('click', rootClick);
    roots[i].innerHTML = '';
    roots[i].classList.remove('is-open');
  }
}

function setOpen(open) {
  if (typeof open !== 'boolean') return;
  var next = !!open;
  if (openState === next) return;
  openState = next;
  if (!drawerRoot) return;
  drawerRoot.classList.toggle('is-open', next);
  var f = fn(drawerHost, 'setDrawerOpen');
  if (f) {
    syncingCollapse = true;
    try { f.call(drawerHost, next); } finally { syncingCollapse = false; }
  }
}

function update(snapshot) {
  if (!mounted || !drawerHost) return;
  if (snapshot && typeof snapshot === 'object') {
    var setter = fn(drawerHost, 'setData');
    if (setter) setter.call(drawerHost, snapshot);
  }
  // 外部直接传快照时按代次处理由 host 负责；这里只做幂等重画。
  renderIfChanged(false);
}

function destroy() {
  if (!mounted && !drawerRoot) return;
  rootClickRemove();
  if (drawerRoot) drawerRoot.classList.remove('is-open', 'dsh-drawer-root');
  mounted = false;
  if (gestureTimer) { clearInterval(gestureTimer); gestureTimer = null; }
  drawerHost = null;
  drawerRoot = null;
  railRoot = null;
  footRoot = null;
  panelRoot = null;
  panelOpen = false;
  openState = null;
  lastSignature = '';
  foldedKeys = [];
}

var api = { mount: mount, update: update, updateLive: updateLive, setGoal: setGoal, updateStatus: updateStatus, setPanelOpen: setPanelOpen, destroy: destroy, setOpen: setOpen, parseLiveSnapshot: parseLiveSnapshot };

export { mount, update, updateLive, setGoal, updateStatus, setPanelOpen, destroy, setOpen, parseLiveSnapshot };
export default api;

if (typeof window !== 'undefined') {
  window.DshDrawer = api;
  if (!window.dshDrawer) window.dshDrawer = api;
}
