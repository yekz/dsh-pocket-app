// DSH Pocket App 前端：地址簿（内网 + 公网双地址）、扫码添加、连接与线路状态。
// 连接逻辑在 Rust 侧（probe / connect / 后台轮询回切），这里只负责 UI 与扫码。
// jsQR 改成动态 import：它只在点「扫码」时用得上，静态引入会让每个用户
// 首屏都下载并解析约 120 KB（压缩后 ~40 KB）的解码器。见 startScan()。
import { checkUpdate, downloadAndInstall, setUpdHandler, startAutoCheck } from './update.js';
import { t, currentLang, LANG_LABELS } from './i18n/generated.js';
import { initLanguage, applyLanguage } from './i18n/runtime.js';
import { effectiveStatus, webviewProbe, FALLBACK_TTL_MS } from './probe-fallback.js';
import { lineCells } from './line-cells.js';
import { pixelToFraction, edgesToHandles, clampFraction } from './split-layout.js';
import { writeViewMode } from './chat-config.js';
import { createLandingCoordinator } from './landing-epoch.js';
import { createViewModeStore } from './view-mode-store.js';
// 共享抽屉资产：本地页与远程页唯一的桌面抽屉渲染真源。
import Drawer from './drawer/drawer.js';
// 模型品牌图标：构建期从 dsh-claude-style 的 Lobe mark 裁好、随 App 一起打包。
// 放 .json 而不是 .js 是为了让守卫测试直接 JSON.parse 校验（见 test/guards/brand-marks.test.js）。
import marks from './brand-marks.json';
// 壳行为配置：抽屉初始开合 / 点会话是否收起 / profile 判定都以它为真源。
import chromeConfig from '../shell/chrome-config.json';

// 桌面平台适配层：clipboard.write 与 media.pick 不进 Rust 命令表。
// 浏览器预览时没有 Tauri IPC，两个函数只在被调用时才用插件，不在加载期抛错。
import { open as desktopDialogOpen } from '@tauri-apps/plugin-dialog';
import { readFile as desktopFsReadFile } from '@tauri-apps/plugin-fs';

import notices from '../src-tauri/licenses/NOTICES.txt?raw';
import rustNotices from '../src-tauri/licenses/RUST-NOTICES.txt?raw';

// Read only bundled text, including when the device has no connection.
document.getElementById('licenseBtn').addEventListener('click', () => {
  const body = document.getElementById('licenseBody');
  body.textContent = notices + '\n' + rustNotices;
  document.getElementById('licenseDialog').showModal();
  body.scrollTop = 0;
  syncShellContext();
});

const invoke = window.__TAURI__?.core?.invoke ?? (() => Promise.reject(new Error('不在 Tauri 里运行')));

// 桌面写剪贴板只写纯文本。富内容写入不在本壳职责内，
// 写不进去时抛给调用方提示，不静默吞掉。
async function desktopWriteClipboard(text) {
  const value = String(text ?? '');
  await navigator.clipboard.writeText(value);
}

// media.pick 只读单文件。上限按原始字节判定，与安卓的 base64 字符长度口径不同：
// 这里拿到的是磁盘文件，size 是字节；base64 只在返回时编码，不参与上限判断。
const DESKTOP_MEDIA_MAX_BYTES = 4 * 1024 * 1024;
async function desktopPickMedia() {
  const filePath = await desktopDialogOpen({ multiple: false, directory: false });
  if (!filePath) return null;
  // 读完整文件后按字节封顶，再转 base64；大文件不进编码流程。
  const bytes = await desktopFsReadFile(filePath, undefined);
  if (bytes.length > DESKTOP_MEDIA_MAX_BYTES) throw new Error(t('文件超过 4 MB'));
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return { name: filePath.split(/[\\/]/).pop() || '', data: btoa(binary), mime: '' };
}

// Kotlin 侧从原生聊天页调这些桥；桌面侧从设置页调用，签名对齐。
window.__pocketDesktopClipboardWrite = desktopWriteClipboard;
window.__pocketDesktopMediaPick = desktopPickMedia;
// 远程页注入的抽屉走 IIFE，拿不到 ES module 的 t()；用全局桥传过去。
window.__pocketT = t;

// 由 app_platform + 窗口宽度解析配置 profile。信号优先级、组合器、fallback、
// 迟滞全部读 chrome-config.json；Kotlin 侧用同一份配置走同一套规则。
function resolveProfile(platform, windowWidth, foldState = null, previous = currentProfile, now = Date.now()) {
  const profiles = chromeConfig.profiles || {};
  const width = Number(windowWidth) || 0;
  const signals = {
    platform: { matches: Boolean(platform) },
    foldState: { matches: foldState === 'folded' || foldState === 'unfolded' },
    folded: { matches: foldState === 'folded' },
    unfolded: { matches: foldState === 'unfolded' },
    windowWidth: { matches: width > 0 },
    smallestWidthDp: { matches: width > 0 },
  };
  for (const name of Object.keys(profiles)) {
    signals['platform_' + name] = { matches: platformMatches(platform, name) };
  }
  const matches = (name) => {
    const def = profiles[name];
    if (!def) return false;
    const resolver = def.resolver || {};
    const keys = Array.isArray(resolver.signalPriority) ? resolver.signalPriority : [];
    const results = keys.map((key) => Boolean(signals[key]?.matches));
    if (!results.length) return false;
    const combinator = resolver.combinator === 'OR' ? 'OR' : 'AND';
    return combinator === 'OR' ? results.some(Boolean) : results.every(Boolean);
  };
  let resolved = Object.keys(profiles).find(matches);
  if (!resolved) {
    const fallback = profiles[platform]?.resolver?.fallback || 'phone';
    resolved = profiles[fallback] ? fallback : 'phone';
  }
  if (resolved !== previous) {
    const hold = Number(profiles[previous]?.resolver?.hysteresisMs || 0);
    if (hold > 0 && now - profileChangedAt < hold) return previous;
  }
  profileChangedAt = now;
  return resolved;
}

function platformMatches(platform, profile) {
  if (profile === 'desktop') return ['macos', 'windows', 'linux'].includes(platform);
  return ['android', 'ios', 'harmony'].includes(platform);
}
let profileChangedAt = 0;
let currentProfile = 'desktop';
let currentPlatform = '';
function behavior(component) {
  return chromeConfig.components?.[component]?.profiles?.[currentProfile] || {};
}
void invoke('app_platform').then((p) => {
  currentPlatform = p || '';
  currentProfile = resolveProfile(currentPlatform, window.innerWidth);
}).catch(() => {});
addEventListener('resize', () => {
  const next = resolveProfile(currentPlatform, window.innerWidth);
  if (next !== currentProfile) currentProfile = next;
});

// 桌面本地壳的 LIVE 数据：底栏胶囊与浮窗共用，来源与安卓一致（Rust fetch_live_counts）。
/** 当前打开的那条会话（`机器id:会话id`）：抽屉里给它一层底色，一眼看出自己在哪。 */
let activeSession = '';
let liveData = null;
async function refreshLive() {
  const colon = activeSession.indexOf(':');
  const sid = colon >= 0 ? activeSession.slice(colon + 1) : '';
  if (!sid) { if (liveData) { liveData = null; Drawer.updateLive(null); } return; }
  try {
    const raw = await invoke('live_counts', { sessionId: sid });
    const next = raw || null;
    liveData = next;
    Drawer.updateLive(next);
  } catch { /* 读不到就保留上一次，不画零 */ }
}
// 每 4 秒刷一次，与远程页注入脚本的 pocketLiveTick 同频。
setInterval(() => { void refreshLive(); }, 4000);
// 启动兜底：冷启动自动续会话时 activeSession 会在 resumeLast 里设置并触发刷新；
// 这里再拉一次，覆盖「已经看过某会话但没走 resumeLast」的路径。
void refreshLive();

const $ = (sel) => document.querySelector(sel);

// 设置页与主题色弹窗都画在本地页，原生会话 WebView 永远盖在 DOM 之上。
// 这里把视图与弹窗状态交给 Rust 统一隐藏 / 恢复会话区，不让会话页盖住本地页。
function syncShellContext() {
  const view = document.body.dataset.view;
  const modal = ['#colorDlg', '#languageDlg', '#editor', '#scanner', '#updDlg', '#licenseDialog']
    .some((sel) => $(sel)?.open);
  void invoke('set_shell_context', {
    view: view === 'settings' || view === 'chat' ? view : 'session',
    modal,
  }).catch(() => {});
}
// 所有 dialog 关闭都走这里：取消、保存、ESC、更新弹窗退出都不漏。
document.addEventListener('close', (ev) => {
  if (ev.target instanceof HTMLDialogElement) syncShellContext();
}, true);

// 跨机器切会话的本地过渡层：整页导航前一直盖住旧画面。
// 目标不存在 / 连不上时揭开，别把用户卡在空白页；兜底超时同样揭开。
function showBootCover(text) {
  const root = document.documentElement;
  root.setAttribute('data-boot-cover', '1');
  const label = $('#bootCoverText');
  if (label && text) label.textContent = text;
}
function hideBootCover() {
  document.documentElement.removeAttribute('data-boot-cover');
}
// 遮罩最长只挂 1.5 秒：8 秒太久，连接失败/事件丢失时用户会以为整个 App 卡死。
// 现在它 pointer-events:none，即使来不及揭也不吞点击。
setTimeout(hideBootCover, 1500);
// 落地的唯一代次源：遮罩揭盖、历史异步注入都认它的 epoch。
// 旧实现的遮罩只能等 8s 兜底定时器揭，用户以为「卡住」；历史回包也没有代次，
// 旧会话的刷新会盖掉新会话。统一从这里发号，过期结果一律不作数。
const landing = createLandingCoordinator();
// 视图模式的单一内存权威：来自 Rust get_view_mode / pocket://view-mode。
// 所有模式判断读它，不再从 localStorage 镜像猜。
const viewModeStore = createViewModeStore();

const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2).toLowerCase(), v);
    // null/undefined/false 表示「不加这个属性」——直接 setAttribute 会写出字符串
    // "null"，而 disabled 只要出现就生效，按钮会莫名变成禁用。
    else if (v === null || v === undefined || v === false) continue;
    else if (v === true) n.setAttribute(k, '');
    else n.setAttribute(k, v);
  }
  for (const kid of kids) if (kid) n.append(kid);
  return n;
};


/** 把二维码内容解析成一条电脑记录。支持两种：
 *  1) dshpocket://add?v=1&name=…&lan=…&lpin=…&wan=…&wpin=…
 *  2) 旧码：http(s)://…/?token=…（单地址，按 URL 主机判定内网/公网） */
export function parseQr(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  if (text.startsWith('dshpocket://')) {
    const q = new URLSearchParams(text.slice(text.indexOf('?') + 1));
    const name = q.get('name') || t('我的电脑');
    const lanUrl = q.get('lan') || '';
    const wanUrl = q.get('wan') || '';
    const tailcatUrl = q.get('tc') || '';
    if (!lanUrl && !wanUrl && !tailcatUrl) return null;
    return {
      id: '', name,
      lanUrl, lanPin: q.get('lpin') || '',
      wanUrl, wanPin: q.get('wpin') || '',
      tailcatUrl,
    };
  }
  // 旧码：链接里带 ?token=
  try {
    const u = new URL(text);
    if (!/^https?:$/.test(u.protocol)) return null;
    const pin = u.searchParams.get('token') || '';
    u.searchParams.delete('token');
    const base = u.origin + (u.pathname === '/' ? '' : u.pathname);
    const isLan = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1\d\d)\.)/.test(u.hostname)
      || u.protocol === 'http:';
    return {
      id: '', name: u.hostname,
      lanUrl: isLan ? base : '', lanPin: isLan ? pin : '',
      wanUrl: isLan ? '' : base, wanPin: isLan ? '' : pin,
      tailcatUrl: '',
    };
  } catch { return null; }
}

let servers = [];
let statusMap = {};   // id → LineStatus（含 lanNote / wanNote / beat）

// 网页壳抽屉心跳条的格数。与原生 Beat.STRIP_CELLS 同口径：16 格约两分钟历史。
// 档位阈值只在 Rust 的 beat_sample 定（BEAT_FAST_MS 等），这里只认 sample.level。
const BEAT_STRIP_CELLS = 16;
// 诊断面板只留一张：抽屉频繁重画，重复 append <dialog> 会堆出多层遮罩。
let beatDlg = null;
// id → { lan/wan: {ok, ms, at} }：WebView 网络栈的复核结果。
// macOS「本地网络」权限可能只拦 App 主进程里的 Rust 裸 socket，而 WebView 能连通；
// 卡片读 effectiveStatus() 合并后的结果，避免「卡片离线、点打开却能进页面」。
let fallbackProbes = {};
const fallbackPending = new Set();
let probing = {};     // id → true：正在探测（不该显示「未探测」，要显示「探测中」）
let conn = {};        // id → { text, done?, error? }：这台电脑正在做什么
let editing = null;
/** 当前分屏了哪几格（label 列表）。空数组 = 单屏。 */
let splitLabels = [];
/** 当前会话全览铺开哪几格（每格是一条进行中的会话）。空数组 = 没开全览。 */
let overviewLabels = [];
/** 布局拖拽发给哪个命令：分屏与全览共用同一套把手，Rust 侧命令不同。 */
let resizeCommand = 'split_resize';

/** 对 Rust 判不通的线路安排一次 WebView 复核（有去重、不阻塞界面）。 */
function kickFallback() {
  for (const s of servers) void runFallback(s.id, statusMap[s.id], s);
}

async function refresh() {
  servers = await invoke('list_servers');
  statusMap = await invoke('status_all');
  render();
  kickFallback();
  // 列表一出现就把探测丢到后台：界面先长出来，状态自己往上填。
  for (const s of servers) {
    if (!statusMap[s.id]) void probeOne(s.id);
  }
}

/** 立刻探一台电脑：卡片先显示「探测中」，结果回来再改。不阻塞任何人点别的。 */
async function probeOne(id) {
  if (probing[id]) return;
  probing[id] = true;
  render();
  try {
    statusMap[id] = await invoke('probe_now', { id });
    const s = servers.find((x) => x.id === id);
    void runFallback(id, statusMap[id], s);
  } catch {
    /* 探测失败不弹错：卡片会显示离线与原因 */
  } finally {
    delete probing[id];
    render();
  }
}

/** 线路胶囊：当前可用通道用主强调色，另一条也通但没走就用中性。 */
function linePill(label, ms, tone) {
  // 窄屏别让「内网 16 ms」占太宽：标签只留一个字，数值与单位不留空格。
  const text = ms == null ? label : `${label} ${ms}ms`;
  return el('span', { class: `pill ${tone}`, text });
}

function headPill(s, st) {
  const c = conn[s.id];
  if (c && !c.error) return el('span', { class: `pill busy`, text: c.done ? t('已连接') : t('连接中') });
  if (probing[s.id]) return el('span', { class: 'pill busy', text: t('探测中') });
  if (!st) return el('span', { class: 'pill', text: t('未探测') });
  // 纯链路耗时（conn）与顶栏、抽屉、设置页同一个口径；旧插件不带 conn 时退回完整请求。
  if (st.lanOk) return linePill(t('内'), st.lanConnMs ?? st.lanMs, 'lan');
  if (st.wanOk) return linePill(t('公'), st.wanConnMs ?? st.wanMs, 'wan');
  return el('span', { class: 'pill off', text: t('离线') });
}

/**
 * Rust 判某条线路「不通」时，借 WebView 的 fetch 再复核一次：它走的网络栈
 * 不一定被「本地网络」权限拦。只补判「通」、不改本来就通的结果，60 秒内复用。
 */
async function runFallback(id, st, s) {
  if (!st || !s) return;
  const jobs = [
    ['lan', s.lanUrl, st.lanOk],
    ['wan', s.wanUrl, st.wanOk],
  ].filter(([kind, url, ok]) => kind && url && !ok);
  if (!jobs.length) return;
  const key = `${id}:${st.channel}:${st.lanNote}:${st.wanNote}:${st.lanMs}:${st.wanMs}:${st.ms}`;
  const fresh = (fallbackProbes[id]?.at ?? 0) + FALLBACK_TTL_MS > Date.now();
  if (fresh && fallbackProbes[id]?.sig === key) return;
  if (fallbackPending.has(key)) return;
  fallbackPending.add(key);
  try {
    // seq 必须在 fetch 之前领：并发探测的完成顺序不等于发起顺序，
    // 回写时再领号会让慢的旧探测带着更大的 seq 覆盖新结果。
    // 老版 Rust 没有这条命令时退回 0，由后端按旧口径在回写时补号。
    const seq = await invoke('reserve_webview_probe_seq').catch(() => 0);
    const results = await Promise.all(jobs.map(async ([kind, url]) =>
      [kind, await webviewProbe(`${url.replace(/\/$/, '')}/?pocket-check=1`)]));
    const entry = { sig: key, at: Date.now() };
    for (const [kind, r] of results) if (r.ok) entry[kind] = r;
    fallbackProbes[id] = entry;
    render();
    // 有线路被复核补判为通，就把合并后的状态回写 Rust。Rust 据此记一格心跳，
    // 面板（读心跳档位）与卡片（读 effectiveStatus）才不会一个写不可用、一个写可达。
    // 回写失败只记日志：卡片已经用 effectiveStatus 显示，IPC 失败不该让它退回离线。
    if (results.some(([, r]) => r.ok)) {
      const merged = effectiveStatus(st, fallbackProbes[id]);
      void invoke('apply_webview_probe', {
        id,
        patch: {
          seq,
          channel: merged.channel,
          reachable: merged.reachable,
          ms: merged.ms,
          lanOk: merged.lanOk,
          lanMs: merged.lanMs,
          wanOk: merged.wanOk,
          wanMs: merged.wanMs,
          lanNote: merged.lanNote,
          wanNote: merged.wanNote,
        },
      }).catch((e) => console.warn('[dsh-pocket] WebView 复核回写失败', e));
    }
  } finally {
    fallbackPending.delete(key);
  }
}

/** 一行线路：探测中 / x ms / 不通 · 原因。原因必须写出来，否则用户不知道去查什么。 */
function lineRow(label, url, ms, ok, note, busy) {
  if (!url) return [];
  // 卡片里的线路按设计稿的语法排：一行「标签 + 地址 + 结果」，结果列不折行；
  // 不通的原因另起一行、标签列留空，把原因对齐到地址那一列下面。
  const c = lineCells({ url, ms, ok, note }, busy);
  const rows = [
    el('div', { class: 'line' },
      el('dt', { text: label }),
      el('dd', { class: 'line-url', title: c.urlTitle, text: c.urlText }),
      el('dd', { class: c.msClass, text: c.msText }),
    ),
  ];
  if (c.noteText) {
    rows.push(el('div', { class: 'line bad' },
      el('dt', { text: '' }),
      el('dd', { class: 'line-url', text: c.noteText }),
    ));
  }
  return rows;
}

/** 卡片里那条「现在在做什么」：连接过程的每一步都写在这里，而不是让按钮沉默。 */
function stepLine(s) {
  const c = conn[s.id];
  if (!c) return null;
  if (c.error) {
    return el('div', { class: 'card-err' },
      `${t('连不上')}：${c.error}`,
      el('div', { class: 'card-hint' }, hintFor(s)),
    );
  }
  return el('div', { class: 'step' }, el('span', { text: c.text || t('正在连接…') }));
}

/**
 * 现在能不能连局域网：true 能 / false 不能 / null 说不准。
 * Android WebView 的 navigator.connection.type 会给出 wifi / cellular 等；
 * 桌面版和部分老 WebView 没有这个字段，一律当「说不准」，交给真实探测。
 */
function lanCapable() {
  const c = navigator.connection || navigator.webkitConnection || navigator.mozConnection;
  if (navigator.onLine === false) return false;
  const type = c && c.type;
  if (!type) return null;
  if (type === 'wifi' || type === 'ethernet' || type === 'unknown') return true;
  if (type === 'cellular' || type === 'none' || type === 'bluetooth') return false;
  return null;
}

/** 把「有没有 Wi-Fi」同步给 Rust：没 Wi-Fi 时内网直接判不通，不用白等超时。 */
function syncLanCapable(kind = 'unknown') {
  const capable = lanCapable() !== false;
  // 网络环境变了：先把「这台机器可能换网了」告诉 Rust 侧——它会清掉退避、
  // 清掉回切冷却、作废「没 Wi-Fi」缓存，并在 1 秒内立刻重探一轮。
  // 改前这里只更新一个布尔值，真正的重连要等下一个轮询周期（最长 320 秒）。
  // 没有 await：探测失败也不该挡住界面刷新。
  // 网络环境变了：旧的 WebView 复核结果必须作废，否则换网后还挂着上一张网的「通」。
  fallbackProbes = {};
  invoke('notify_network_changed', { reason: `webview:${kind}` }).catch(() => {});
  invoke('set_lan_capable', { capable })
    .then(() => refresh())
    .catch(() => {});
}

/** 两条都连不上时给一句可执行的话，而不是只留「不通」。 */
function hintFor(s) {
  if (lanCapable() === false) return t('手机没连 Wi-Fi，所以内网连不上；连上电脑所在的 Wi-Fi，或用公网地址。');
  if (!s.wanUrl) return t('手机和电脑要在同一个 Wi-Fi；出门用要先在插件里开公网隧道。');
  return t('内网要在同一个 Wi-Fi；公网隧道可能没开，或地址已变。');
}

/**
 * 电脑是哪一家的：插件的快照里带 process.platform，只看图标形状不做品牌冒用。
 * 必须放在模块顶层：buildCard（设置页卡片）和抽屉 adapter 都要用它，
 * 写进函数里会让启动时的 render() 抛 ReferenceError，
 * 后面的监听器一个都挂不上——整页看起来「点哪都没反应」。
 */
function platformClass(platform) {
  if (platform === 'darwin') return 'mac';
  if (platform === 'win32') return 'win';
  if (platform === 'linux') return 'linux';
  return 'unknown';
}

// 增量渲染用的节点缓存：id → 该卡片的 DOM 引用。
// 改前每次 render() 都 list.replaceChildren() 全量重建：后台每 10 秒广播一次状态，
// 就意味着一天 8000+ 次整表 reflow（还会打断正在进行的点击/焦点）。
const cardCache = new Map();

/** 地址簿里没有平台信息，得从这台电脑的会话快照里按 id 找；找不到就返回空串（不画图标）。 */
function platformOf(serverId) {
  const servers = Array.isArray(sessionsData.servers) ? sessionsData.servers : [];
  const entry = servers.find((s) => s && s.id === serverId);
  const cls = platformClass(entry && entry.platform);
  return cls === 'unknown' ? '' : cls;
}

/** 建一张卡片，返回后续增量更新要用的引用。只在首次出现或结构（地址/名字）变化时调用。 */
function buildCard(s) {
  const cache = { server: s, sig: cardSig(s) };
  // 名字前放这台电脑的平台图标（快照里的 process.platform）：多台机器扫一眼就知道哪台是哪台。
  const cardIco = platformOf(s.id);
  const h3 = el('h3', {},
    ...(cardIco ? [el('span', { class: `card-ico ${cardIco}`, 'aria-hidden': 'true' })] : []),
    el('span', { class: 'card-name', text: s.name, title: s.name }),
  );
  const pillSlot = el('span', {});
  const lines = el('dl', { class: 'lines' });
  // 固定的占位容器：连接步骤那一行的内容整体替换，容器本身不动
  const stepSlot = el('div', {});
  // 所有回调都读 cache.server 而不是闭包里的 s：只改了密码（地址没变）时
  // 卡片不会重建，若绑的是旧的 s 就会拿错密码去连。
  const openBtn = el('button', { class: 'btn primary', text: t('打开'), onclick: () => connect(cache.server) });
  const probeBtn = el('button', {
    class: 'btn text',
    text: t('重新探测'),
    onclick: () => void probeOne(cache.server.id),
  });
  const delBtn = el('button', {
    class: 'btn text',
    text: t('删除'),
    'data-del': s.id,
    onclick: () => removeServer(cache.server),
  });
  cache.root = el('article', { class: 'card' },
    el('div', { class: 'card-head' }, h3, pillSlot),
    lines,
    stepSlot,
    el('div', { class: 'actions' },
      openBtn,
      el('span', { class: 'spacer' }),
      probeBtn,
      el('button', { class: 'btn text', text: t('编辑'), onclick: () => openEditor(cache.server) }),
      delBtn,
    ),
  );
  cache.h3 = h3;
  cache.pillSlot = pillSlot;
  cache.lines = lines;
  cache.stepSlot = stepSlot;
  cache.openBtn = openBtn;
  cache.probeBtn = probeBtn;
  cache.delBtn = delBtn;
  return cache;
}

/** 结构签名：只有这些字段变了才需要重建卡片（名字、两条地址）。 */
function cardSig(s) {
  return `${s.name}\u0000${s.lanUrl ?? ''}\u0000${s.wanUrl ?? ''}\u0000${s.tailcatUrl ?? ''}`;
}

/** 把最新状态刷进已有的卡片节点，不新建节点、不重建列表。 */
function updateCard(cache, s) {
  const st = effectiveStatus(statusMap[s.id], fallbackProbes[s.id]);
  const busy = Boolean(probing[s.id]);
  const c = conn[s.id];
  const connecting = Boolean(c && !c.error && !c.done);

  // 密码等没进签名的字段也要跟着更新，否则「打开」用旧密码
  cache.server = s;
  const cls = `card${connecting ? ' is-busy' : ''}`;
  if (cache.root.className !== cls) cache.root.className = cls;
  if (cache.h3.textContent !== s.name) { cache.h3.textContent = s.name; cache.h3.title = s.name; }

  // 胶囊内容会整块换掉（类名/文本都变），只在包装节点里替换，代价是几个小节点
  cache.pillSlot.replaceChildren(headPill(s, st));

  // 线路行：两条地址固定，文本按状态更新
  // 三条线路按统一称呼（m01912）：内网 / 中转 / Tailcat。
  const wanted = [];
  // 每行给的是这条线自己的纯链路耗时；旧插件不带 conn 时退回完整请求。
  if (s.lanUrl) wanted.push({ label: t('内网'), url: s.lanUrl, ms: st?.lanConnMs ?? st?.lanMs, ok: st?.lanOk, note: st?.lanNote });
  if (s.wanUrl) wanted.push({ label: t('中转'), url: s.wanUrl, ms: st?.wanConnMs ?? st?.wanMs, ok: st?.wanOk, note: st?.wanNote });
  if (s.tailcatUrl) wanted.push({ label: 'Tailcat', url: s.tailcatUrl.slice(0, 24) + '…', ms: st?.tailcatConnMs ?? st?.tailcatMs, ok: st?.tailcatOk, note: st?.tailcatNote });
  // 线路区整块按需重建：不通行会多出一条原因行，行数随状态变，
  // 用「按索引改文本」要维护两套结构，得不偿失。一次状态刷新只建几个小节点。
  const rows = wanted.flatMap((r) => lineRow(r.label, r.url, r.ms, r.ok, r.note, busy));
  const sig = rows.map((n) => n.textContent).join('\u0000');
  if (cache.linesSig !== sig) {
    cache.linesSig = sig;
    cache.lines.replaceChildren(...rows);
  }

  // 「连接中 / 连不上」那一行：内容整体替换，容器不动。
  // 容器本身是 .card 的 flex 子项、会吃掉 12px 的 gap，没内容时必须 hidden，
  // 否则卡片在空闲状态下比改前多出一条空白。
  const stepEl = stepLine(s);
  cache.stepSlot.replaceChildren(...(stepEl ? [stepEl] : []));
  cache.stepSlot.hidden = !stepEl;

  const openText = connecting ? t('连接中…') : t('打开');
  if (cache.openBtn.textContent !== openText) cache.openBtn.textContent = openText;
  if (cache.openBtn.disabled !== connecting) cache.openBtn.disabled = connecting;
  if (cache.probeBtn.disabled !== busy) cache.probeBtn.disabled = busy;
  if (cache.delBtn.getAttribute('data-del') !== s.id) cache.delBtn.setAttribute('data-del', s.id);
}

function render() {
  const list = $('#list');
  $('#empty').hidden = servers.length > 0;
  const alive = new Set();
  let cursor = list.firstElementChild;
  for (const s of servers) {
    alive.add(s.id);
    let cache = cardCache.get(s.id);
    // 名字或地址改了：结构变了，整张重建（编辑保存后每台只发生一次）
    if (!cache || cache.sig !== cardSig(s)) {
      const fresh = buildCard(s);
      if (cache && cache.root.parentNode === list) {
        cache.root.replaceWith(fresh.root);
        // replaceWith 后 cursor 指向的可能是已被摘掉的旧节点，
        // 后面 insertBefore(cursor) 会抛 NotFoundError；把 cursor 归位到新节点。
        if (cursor === cache.root) cursor = fresh.root;
      }
      cardCache.set(s.id, fresh);
      cache = fresh;
    }
    updateCard(cache, s);
    // 顺序没变就不动 DOM：改前是每次整表 replaceChildren，即使状态一模一样
    // 也要重建所有节点并重新布局。这里只在位置不对时才搬。
    if (cursor === cache.root) {
      cursor = cursor.nextElementSibling;
    } else {
      list.insertBefore(cache.root, cursor);
    }
  }
  // 删掉的电脑：连缓存一起清理
  for (const [id, cache] of cardCache) {
    if (!alive.has(id)) {
      cache.root.remove();
      cardCache.delete(id);
    }
  }
}

/** 提示条：WebView 里 alert()/confirm() 不一定有人实现，失败信息必须自己画到页面上。 */
let noteTimer = 0;
function setNote(text, bad = false) {
  const note = $('#note');
  clearTimeout(noteTimer);
  if (!text) { note.hidden = true; return; }
  note.textContent = text;
  note.classList.toggle('bad', Boolean(bad));
  note.hidden = false;
  if (!bad) noteTimer = setTimeout(() => { note.hidden = true; }, 4000);
}

/** 连接兜底导航的代次：500ms 后只有最后一发意图能跳，防止连点两台被旧导航拽回。 */
let connectGen = 0;

/** 连接：先在本卡内逐行报进度（探测内网 → 退公网 → 打开），
 *  点了就有反应，其它卡片也不受影响。 */
async function connect(s) {
  const prev = conn[s.id];
  if (prev && !prev.error && !prev.done) return;   // 已经在连，别叠第二次
  conn[s.id] = { text: t('正在连接…') };
  setNote('');
  render();
  try {
    // 横屏时把「电脑版」写进目标页 URL：跨机器导航不会走 MainActivity.applyMode()
    // 的 loadUrl(withLayout(...))，不带这个参数首帧会按窄视口回落成手机版。
    let landscape = false;
    try { landscape = !!window.PocketOrientation?.isLandscape?.(); } catch {}
    const url = await invoke('connect', { id: s.id, channel: null, desktopLayout: landscape });
    conn[s.id] = { text: t('已打开，正在跳转…'), done: true };
    render();
    // Rust 侧已经 navigate 过一次；Android WebView 上它可能不生效，
    // 所以 500ms 后还停在地址簿（页面没被换掉）就自己跳一次。
    // 代次校验：500ms 内又点了别的机器、或用户已切页，旧兜底导航不能把页面拽回去。
    const intent = ++connectGen;
    setTimeout(() => {
      if (intent !== connectGen || document.hidden) return;
      if (url) window.location.href = url;
    }, 500);
  } catch (err) {
    conn[s.id] = { error: String(err?.message ?? err) };
    render();
  }
}

// ---------- 工作区抽屉 ----------
// 数据由各机器的 dsh-pocket 插件算好、经代理本地端点给到 Rust，Rust 聚合成
// { at, servers:[{ id, name, channel, online, workspaces:[{ id, title, sessions:[…] }] }] }
// 再经 pocket://sessions 推过来。本地页从不读远程页面的 DOM——那样既拿不到离线机器，
// 也会把「已归档」的判定复制一份到壳里（归档集合是注册表的事，只有插件有）。
let sessionsData = { at: 0, servers: [] };
/** 抽屉关闭动画的隐藏定时器（F2）：关后 180ms 内再开要取消它。 */
let drawerHideTimer = 0;
/** 会话快照代次（F9）：刷新 RPC 的慢回包不能盖掉 SSE 推来的新快照。 */
let sessionsGen = 0;
/** 每类事件的帧序。同一 gen 的连续两帧靠 eventSeq 区分，避免桌面也被误丢。 */
const eventSeqByKind = new Map();
function nextSeenEventSeq(kind, incoming) {
  const prev = eventSeqByKind.get(kind) || 0;
  if (incoming > 0 && incoming <= prev) return false;
  if (incoming > 0) eventSeqByKind.set(kind, incoming);
  return true;
}
/** 统一落快照：只有代次不小于当前值才生效，旧回包自己早退。 */
function applySessions(payload, gen) {
  if (gen < sessionsGen) return false;
  sessionsGen = gen;
  sessionsData = payload || sessionsData;
  return true;
}

/**
 * 行内模型标签：品牌图标已经说明厂商，名字里那段前缀就省掉，给标题腾宽度。
 * deepseek-v4.1-flash → v4.1-flash。全名不丢——会话行 title 仍带 model.model。
 */
function shortModel(name, brand) {
  if (!name) return '';
  const mark = marks[brand] || {};
  const word = String(mark.word || '').toLowerCase();
  if (word && name.toLowerCase().indexOf(word) === 0) {
    const rest = name.slice(word.length).replace(/^[-_.\s]+/, '');
    if (rest) return rest;
  }
  return name;
}

// 抽屉渲染交给共享资产 drawer.js。这里只保留数据拉取与代次判断；
// 老的 renderDrawer / 折叠签名 / 心跳面板都由共享 JS 承担。
// 折叠键沿用旧 localStorage 名，共享 JS 用 getCollapsed/setCollapsed 读写。
const FOLDED_WS_KEY = 'pocket.drawer.foldedWs';
function readFoldedSet() {
  try {
    const raw = localStorage.getItem(FOLDED_WS_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(list) ? list : []);
  } catch {
    return new Set();
  }
}
const foldedWs = readFoldedSet();
let foldedSaveTimer = 0;
function persistFoldedWs() {
  clearTimeout(foldedSaveTimer);
  foldedSaveTimer = setTimeout(() => {
    try { localStorage.setItem(FOLDED_WS_KEY, JSON.stringify([...foldedWs])); } catch { /* 隐私模式忽略 */ }
  }, 150);
}

// 已读账本：键 "机器id:会话id" → 最近一次点开的时间戳。
// 抽屉用它判断「待读」蓝点；存 localStorage，因此重启后已读的会话不会又变回待读。
const SEEN_KEY = 'pocket.seenAt';
function readSeenAll() {
  try { const raw = localStorage.getItem(SEEN_KEY); const v = raw ? JSON.parse(raw) : {}; return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
}
function noteSeen(serverId, sessionId) {
  if (!serverId || !sessionId) return;
  try {
    const all = readSeenAll();
    all[`${serverId}:${sessionId}`] = Date.now();
    const kept = Object.entries(all).filter(([k, ts]) => k.includes(':') && typeof ts === 'number').sort((a, b) => b[1] - a[1]).slice(0, 200);
    localStorage.setItem(SEEN_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch { /* 隐私模式写不进去就退化成每次启动重置 */ }
}
function seenAtOf(serverId, sessionId) {
  const v = readSeenAll()[`${serverId}:${sessionId}`];
  return typeof v === 'number' && isFinite(v) ? v : 0;
}

// ---------- 主题色 ----------
// 预设来自安卓 ThemeColorPrefs.COMMON_PRESETS，同一套色值。
const THEME_COLOR_KEY = 'pocket.themeColor';
const THEME_PRESETS = [
  [t('陶土'), '#d97757'], [t('靛蓝'), '#3b5bdb'], [t('松绿'), '#1a7f37'],
  [t('紫罗兰'), '#7048e8'], [t('玫红'), '#c2255c'],
];
function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
/** 覆盖陶土系三个语义变量 + 共享抽屉的对应 token，页面与竖条一起换色。 */
function applyThemeColor(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return;
  const root = document.documentElement;
  const value = String(hex).trim();
  root.style.setProperty('--clay', value);
  root.style.setProperty('--clay-deep', value);
  root.style.setProperty('--clay-wash', `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.14)`);
  root.style.setProperty('--dsh-drawer-clay', value);
  root.style.setProperty('--dsh-drawer-clay-deep', value);
  root.style.setProperty('--dsh-drawer-clay-wash', `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.18)`);
  // 底栏胶囊 / 浮窗的运行态强调色也跟着主题色走，否则选了色只有抽屉变、底栏还是旧陶土。
  root.style.setProperty('--dsh-drawer-live-clay', value);
  root.style.setProperty('--dsh-drawer-live-clay-deep', value);
  root.style.setProperty('--dsh-drawer-live-clay-wash', `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.18)`);
}
function themeColorLabel(hex) {
  const hit = THEME_PRESETS.find(([, v]) => v.toLowerCase() === String(hex || '').toLowerCase());
  return hit ? t(hit[0]) : (hex || t('陶土'));
}
function syncThemeColorRow(hex) {
  const row = $('#themeColorValue');
  if (row) row.textContent = themeColorLabel(hex);
}
function openThemeColorPicker() {
  const dlg = $('#colorDlg');
  if (!dlg) return;
  const current = localStorage.getItem(THEME_COLOR_KEY) || '';
  const wrap = $('#colorSwatches');
  if (wrap) {
    wrap.replaceChildren(...THEME_PRESETS.map(([name, hex]) => {
      const b = el('button', { type: 'button', class: 'color-swatch', title: hex, 'data-hex': hex }, el('i', { style: `background:${hex}` }), el('span', { text: t(name) }));
      if (current.toLowerCase() === hex.toLowerCase()) b.classList.add('on');
      return b;
    }));
  }
  const hexInput = $('#colorHex');
  if (hexInput) hexInput.value = current || '';
  dlg.showModal();
  syncShellContext();
}
$('#colorSwatches')?.addEventListener('click', (ev) => {
  const btn = ev.target.closest('[data-hex]');
  if (!btn) return;
  const hex = btn.getAttribute('data-hex');
  $('#colorHex').value = hex;
  document.querySelectorAll('#colorSwatches .color-swatch').forEach((n) => n.classList.toggle('on', n === btn));
});
$('#themeColorBtn')?.addEventListener('click', openThemeColorPicker);
$('#colorCancel')?.addEventListener('click', () => $('#colorDlg')?.close());
$('#colorSave')?.addEventListener('click', () => {
  const value = String($('#colorHex')?.value || '').trim();
  if (!hexToRgb(value)) { setNote(t('色值无效，请输入 #RRGGBB'), true); return; }
  try { localStorage.setItem(THEME_COLOR_KEY, value); } catch { /* 隐私模式写不进去，本次仍生效 */ }
  applyThemeColor(value);
  syncThemeColorRow(value);
  $('#colorDlg')?.close();
  setNote(t('主题色已更新'), false);
});
(function initThemeColor() {
  try {
    const saved = localStorage.getItem(THEME_COLOR_KEY);
    if (!saved) return;
    applyThemeColor(saved);
    syncThemeColorRow(saved);
  } catch { /* 读不到就用默认陶土 */ }
})();

/** 语言选择弹窗：复用主题色弹窗的样式，列出五语，选完即切并重绘。 */
function openLanguagePicker() {
  const dlg = $('#languageDlg');
  if (!dlg) return;
  const wrap = $('#languageSwatches');
  if (wrap) {
    wrap.replaceChildren(...Object.entries(LANG_LABELS).map(([code, label]) => {
      const b = el('button', { type: 'button', class: 'color-swatch', 'data-lang': code }, el('span', { text: label }));
      if (code === currentLang()) b.classList.add('on');
      return b;
    }));
  }
  dlg.showModal();
  syncShellContext();
}
$('#languageBtn')?.addEventListener('click', openLanguagePicker);
$('#languageCancel')?.addEventListener('click', () => $('#languageDlg')?.close());
$('#languageSwatches')?.addEventListener('click', (ev) => {
  const btn = ev.target.closest('[data-lang]');
  if (!btn) return;
  applyLanguage(btn.getAttribute('data-lang'), () => {
    if (typeof render === 'function') render();
    if (typeof updateModeBtn === 'function') updateModeBtn();
    if (typeof syncThemeColorRow === 'function') syncThemeColorRow(localStorage.getItem(THEME_COLOR_KEY) || '');
    if (typeof syncSplitBtn === 'function') syncSplitBtn();
    if (typeof syncOverviewBtn === 'function') syncOverviewBtn();
  });
  $('#languageDlg')?.close();
});

/** 当前应用版本：从 Rust 取一次，共享竖条版本键直接读这个缓存。 */
let appVersion = '0.1.0';

// 自动续会话的取消开关。必须在使用它的 adapter.setDrawerOpen 之前声明：
// Drawer.mount() 会尽职地回调 setDrawerOpen(true) 打开抽屉，那时若这两个 let
// 还在 TDZ 里，cancelAutoResume() 会抛「Cannot access before initialization」，
// 导致 mount 中断、后续 click 事件委托没绑上——表现就是整条抽屉点了没反应。
let autoResumeTimer = 0;
let autoResumeCancelled = false;

// 共享抽屉与本地页之间的 adapter。所有动作走已有实现，没有后端能力的方法
// 留安全空实现（toast 提示），不在共享 JS 里拼地址或重算业务状态。
const drawerHost = {
  capabilities: {},
  getData: () => sessionsData,
  setData: (snap) => { sessionsData = snap || sessionsData; },
  getStatus: () => statusMap,
  getCurrentSessionId: () => activeSession,
  getCollapsed: (key) => foldedWs.has(key),
  setCollapsed: (key, value) => {
    if (value) foldedWs.add(key); else foldedWs.delete(key);
    persistFoldedWs();
  },
  getMachines: () => servers.map((s) => ({ id: s.id, name: s.name })),
  getVersion: () => appVersion,
  getBrandMarks: () => marks,
  getInitialOpen: () => behavior('leftDrawer').initialOpen !== false,  // 冷启动开合由配置决定
  refreshSessions: () => {
    // 显式刷新是最新数据，直接落地并重画：走代次比较会被并发的事件推送挡掉，
    // 表现为「点了刷新/刚打开抽屉，列表还是空的」。
    invoke('sessions_refresh').then((payload) => {
      if (!payload || !Array.isArray(payload.servers)) return;
      sessionsGen += 1;
      sessionsData = payload;
      Drawer.update(sessionsData);
    }).catch(() => { /* 拉不到就显示上一份缓存 */ });
  },
  openSession: (serverId, sessionId) => {
    const server = servers.find((s) => s.id === serverId)
      ?? (sessionsData.servers || []).find((s) => s && s.id === serverId);
    // 找不到会话对象也要能点开：抽屉里的行来自快照，地址簿刷新后可能已经不同步。
    // 旧实现拿不到 sess 就静默 return，用户看到的就是「点了没反应」。
    const sess = (server && (server.workspaces || [])
      .flatMap((w) => Array.isArray(w.sessions) ? w.sessions : [])
      .find((s) => s && s.id === sessionId)) || { id: sessionId, title: '' };
    if (!server) { setNote(t('那台电脑已经不在地址簿里了'), true); return; }
    void pickSession(server, sess);
  },
  openSettings,
  openUpdate: () => { void checkUpdate(true); },
  setTheme: () => { toggleTheme(); },
  chooseColor: () => { openThemeColorPicker(); },
  // 开合：共享 JS 通过 setDrawerOpen 回调本地页，保持正文位移与按钮状态同步。
  setDrawerOpen: (open) => {
    const drawer = $('#drawer');
    const mask = $('#drawerMask');
    if (open) {
      if (!drawer) return;
      clearTimeout(drawerHideTimer);
      drawer.hidden = false;
      if (mask) mask.hidden = false;
      document.body.classList.add('drawer-open');
      cancelAutoResume();
      const trigger = $('#footDrawer');
      if (trigger) trigger.setAttribute('aria-expanded', 'true');
      // 告诉 Rust 抽屉已展开：它按固定壳尺寸算会话区宽度并立刻重排 webview。
      invoke('set_drawer_open', { open: true }).catch(() => {});
    } else {
      document.body.classList.remove('drawer-open');
      if (mask) mask.hidden = true;
      const trigger = $('#footDrawer');
      if (trigger) trigger.setAttribute('aria-expanded', 'false');
      if (drawer) {
        clearTimeout(drawerHideTimer);
        drawerHideTimer = setTimeout(() => { drawer.hidden = true; }, 180);
      }
      invoke('set_drawer_open', { open: false }).catch(() => {});
    }
  },

  setPanelOpen: () => { /* 浮窗开合是共享 JS 的内部状态，本地页无需额外桥 */ },
  setSingleWindow: () => {
    if (overviewLabels.length) void toggleOverview();
    if (splitLabels.length) void toggleSplit();
  },
  splitScreen: () => { if (!splitLabels.length) void toggleSplit(); },
  overview: () => { if (!overviewLabels.length) void toggleOverview(); },
  // DSH 自带侧栏在远程会话页里，本地底栏这两个键通过注入的钩子操作它。
  // 没有会话页（还没点开会话）时钩子不存在，给一句可见提示即可。
  // DSH 自带侧栏在远程会话页里，本地页通过 Rust eval 远程 webview 的钩子点官方按钮。
  toggleSidebar: () => {
    invoke('toggle_remote_sidebar', { side: 'left' })
      .then((ok) => { if (!ok) setNote(t('先打开一条会话，再切 DSH 侧栏'), false); })
      .catch(() => setNote(t('切侧栏失败'), true));
  },
  toggleRightbar: () => {
    invoke('toggle_remote_sidebar', { side: 'right' })
      .then((ok) => { if (!ok) setNote(t('先打开一条会话，再切 DSH 右侧栏'), false); })
      .catch(() => setNote(t('切右侧栏失败'), true));
  },
  showToast: (text) => setNote(text || ''),
  newSession: () => { setNote(t('新建会话请在 DSH 里操作'), false); },
  archiveSession: () => { setNote(t('归档请在 DSH 里操作'), false); },
  // 点开会话即记为已读：抽屉的待读蓝点靠这个时间戳消掉，且跨重启保留。
  markActioned: (serverId, sessionId) => {
    noteSeen(serverId, sessionId);
    Drawer.update(sessionsData);
  },
  getSeenAt: (serverId, sessionId) => seenAtOf(serverId, sessionId),
  handleGoalAction: (action) => { setNote(t('目标操作暂不可用：') + action, false); },
  showHeartbeat: (serverId) => {
    const st = statusMap[serverId];
    const samples = Array.isArray(st && st.beat) ? st.beat : [];
    if (!samples.length) { setNote(t('这台电脑暂时没有心跳采样'), false); return; }
    const last = samples[samples.length - 1];
    setNote(t('心跳：{ms} · {count} 个采样', { ms: last.ms == null ? t('不通') : last.ms + ' ms', count: samples.length }), false);
  },
  openAgentSession: (parentSessionId, agentId) => {
    const s = servers.find((x) => `${x.id}:${parentSessionId}` === activeSession) || servers[0];
    if (s) void pickSession(s, { id: agentId });
    else setNote(t('子代理会话暂不可用'), false);
  },
  // 底栏胶囊 / 浮窗与安卓共用 Rust 的 live_counts（读插件 /__dsh-pocket/live）。
  // 按当前会话定时刷新；读不到回 null，胶囊保持空壳不画零。
  getLive: () => liveData,
};

// 挂载共享抽屉：#drawer 同时是兼容容器与共享根。
const drawerRoot = $('#drawer');
if (drawerRoot) drawerRoot.hidden = false;
Drawer.mount(drawerHost, drawerRoot);

// 桌面端：把会话区矩形报给 Rust，远程 WebView 只占这一块，壳留在本地页。
function reportStageBounds() {
  const stage = $('#sessionStage');
  if (!stage) return;
  const r = stage.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return;

  invoke('report_stage_bounds', { x: r.left, y: r.top, width: r.width, height: r.height }).catch(() => {});
}
reportStageBounds();
addEventListener('resize', reportStageBounds);
new ResizeObserver(reportStageBounds).observe($('#app'));

// 冷启动主动拉一次会话：真实环境里 Rust 也会推 pocket://sessions，但推送可能晚于首帧，
// 抽屉会先显示「没有电脑」。这里补一次主动拉取，首屏就有人内容可看。
drawerHost.refreshSessions();
function openDrawer() {
  // 原生壳接管时仍转给原生；未接管则统一走共享抽屉的开合。
  if (window.PocketUI && window.PocketUI.openDrawer) {
    try {
      if (window.PocketUI.openDrawer() === true) return;
    } catch (e) { /* 桥坏了，退回共享抽屉 */ }
  }
  window.__pocketOpenDrawer = openDrawer;
  window.__pocketCloseDrawer = closeDrawer;
  try { window.PocketUI && window.PocketUI.setDrawerOpen(true); } catch (e) { /* 没有原生桥 */ }
  Drawer.setOpen(true);
  // 打开才拉一次：抽屉没人看时不打扰任何机器
  drawerHost.refreshSessions();
}
function closeDrawer() {
  try { window.PocketUI && window.PocketUI.setDrawerOpen(false); } catch (e) { /* 没有原生桥 */ }
  Drawer.setOpen(false);
}

// 原生返回键（MainActivity.kt）关抽屉时调这里：本地页是抽屉的拥有者，
// 状态必须走同一条 closeDrawer，才不会出现「原生以为关了、页面还开着」。
window.__pocketCloseDrawer = closeDrawer;

/** 点一条会话：先切到那台电脑，再让它的页面切到那个会话。
 *  原生模式下不导航远程整页，直接开本地聊天页。 */
async function pickSession(server, sess) {
  // 点会话是否收起抽屉由配置决定（phone=true，宽屏/桌面=false）。
  if (behavior('leftDrawer').closeOnSessionPick === true) closeDrawer();
  rememberLast({ serverId: server.id, sessionId: sess.id });
  noteViewed(server.id, sess.id);
  activeSession = `${server.id}:${sess.id}`;
  void refreshLive(); // 切到新会话立即取它的 LIVE，不等下一轮 4 秒

  if (viewModeStore.get() === 'native') {
    void openChatView(server.id, sess.id);
    return;
  }

  showView('session');
  const target = servers.find((s) => s.id === server.id) ?? { id: server.id, name: server.name };
  try {
    // 顺序与「继续上次的会话」保持一致：先把 WebView 切到这台机器，再点名那条会话。
    // 反过来（直接 open_session 再退 connect）实测进不去——目标页还没加载，
    // pending_sessions 没有承载它的 webview，命令等于空转。
    await connect(target);
    // connect 里有一发 500ms 的兜底跳转（把页面拉回该机器首页）。
    // 代次 +1 让它作废，否则它会把刚打开的会话盖成首页。
    connectGen += 1;
    await invoke('open_session', { id: server.id, sessionId: sess.id });
  } catch (err) {
    setNote(t('打开会话失败：{err}', { err: err?.message ?? err }), true);
  }
}

// ---------- 会话页 / 设置页 与「上次的会话」 ----------
// 会话页是 App 唯一的落点：有上次的会话就自动接着上次那台机器那个会话，
// 没有（或续不上）就停在会话页空态。设置页只能从抽屉底部进来。
// 记住的是「机器 + 会话」，只存在本机页面（localStorage），不上传、不进地址簿。
const LAST_KEY = 'pocket.lastSession';

function rememberLast(value) {
  try {
    localStorage.setItem(LAST_KEY, JSON.stringify({ ...value, at: Date.now() }));
  } catch (e) { /* 隐私模式写不进去就算了，不影响本次使用 */ }
}

function readLast() {
  try {
    const raw = localStorage.getItem(LAST_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw);
    return v && typeof v.serverId === 'string' ? v : null;
  } catch (e) {
    return null;
  }
}

// 「这台设备看过哪些会话」：键 `机器 id:会话 id`，值是最近一次打开的时间戳。
// 为什么不只看 lastSession：那只是「最后点过的那一条」，别的设备在别处开会话不会经过本机；
// 反过来启动自动跳转必须是本机真看过的那条（用户要的），所以两件事分开记。
// 只存本机 localStorage，不上传；保留最近 30 条，多的自然淘汰。
const VIEWERS_KEY = 'pocket.sessionViewers';

function readViewers() {
  try {
    const raw = localStorage.getItem(VIEWERS_KEY);
    const v = raw ? JSON.parse(raw) : {};
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (e) {
    return {};
  }
}

function noteViewed(serverId, sessionId) {
  if (!serverId || !sessionId) return;
  try {
    const all = readViewers();
    all[`${serverId}:${sessionId}`] = Date.now();
    const kept = Object.entries(all)
      .filter(([k, ts]) => k.includes(':') && typeof ts === 'number' && Number.isFinite(ts))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 30);
    localStorage.setItem(VIEWERS_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch (e) { /* 隐私模式写不进去就退化成「每次手动选」 */ }
}

/** 从旧版本升上来时 `lastSession` 已经有值、`viewers` 还是空：
 *  把那条补记成「本机看过」，否则升级后第一次启动会白白丢掉自动续会话。 */
function seedViewers() {
  if (Object.keys(readViewers()).length) return;
  const last = readLast();
  if (last?.serverId && last.sessionId) noteViewed(last.serverId, last.sessionId);
}

/** 会话没了/被归档：删掉这条记录，下次启动去试更新的一条，而不是一直卡在失败上。 */
function forgetViewed(serverId, sessionId) {
  try {
    const all = readViewers();
    delete all[`${serverId}:${sessionId}`];
    localStorage.setItem(VIEWERS_KEY, JSON.stringify(all));
  } catch (e) { /* 写不进去也会在下次启动再试一次，不影响当前使用 */ }
}

/** 本机最近看过的那条会话（跨机器取最新），没有就 null。 */
function lastViewed() {
  const all = readViewers();
  let best = null;
  for (const [key, ts] of Object.entries(all)) {
    if (typeof ts !== 'number' || !Number.isFinite(ts)) continue;
    const cut = key.indexOf(':');
    if (cut <= 0) continue;
    if (!best || ts > best.at) best = { serverId: key.slice(0, cut), sessionId: key.slice(cut + 1), at: ts };
  }
  return best;
}

/**
 * 原生聊天页的会话兜底链：先本机最近看过的一条，再从会话快照里挑第一条可显示的会话。
 * 网页模式下 WebView 停在远程 DSH 页，本地页没机会记「最近看过哪条」；壳从远程页
 * eval 出会话 id 经落地参数带过来，拿不到时才走这里，保证原生页不空着。
 * 只挑非 blank 的会话，跟抽屉的显示规则一致——空白新会话在原生页里没有内容可读。
 */
function fallbackSession() {
  const seen = lastViewed();
  if (seen) return { serverId: seen.serverId, sessionId: seen.sessionId };
  const list = Array.isArray(sessionsData.servers) ? sessionsData.servers : [];
  for (const server of list) {
    for (const ws of (Array.isArray(server.workspaces) ? server.workspaces : [])) {
      for (const sess of (Array.isArray(ws.sessions) ? ws.sessions : [])) {
        if (!sess.blank && sess.id) return { serverId: server.id, sessionId: sess.id };
      }
    }
  }
  return null;
}

/** 本地壳视图：会话页（默认）、设置页、原生聊天页。其它名字一律忽略。 */
const VIEWS = new Set(['session', 'settings', 'chat']);

/** 上次停在会话页还是设置页：下次打开 App 回到同一处。
 *  没有这一条时，「自动续上次会话」和「进设置页」必然打架——用户明明在设置页退出，
 *  再打开就被拽回会话。 */
const VIEW_KEY = 'pocket.lastView';

/** 只切会话页 / 设置页 / 聊天页三块视图，不碰抽屉。 */
function showView(name) {
  if (!VIEWS.has(name)) return;
  const session = $('#session');
  const settings = $('#settings');
  const chat = $('#chat');
  if (session) session.hidden = name !== 'session';
  if (settings) settings.hidden = name !== 'settings';
  if (chat) chat.hidden = name !== 'chat';
  // 设置页自带「‹ 返回 / 设置 / +」那一条头，再叠一条 App 的「d DSH Pocket」就是两个标题打架
  document.body.dataset.view = name;
  syncShellContext();
  try { localStorage.setItem(VIEW_KEY, name); } catch (e) {}
  // 会话区只有切到 session 视图后才有尺寸。视图一变就重报，
  // 否则远程 WebView 会拿不到矩形而退回整窗，盖住本地壳。
  reportStageBounds();
}

/** 在原生聊天页打开一条会话：记下目标并切视图。
 *  Android 原生模式由 Kotlin NativeChatView 接管画面；网页模式继续用远程 DSH 页。 */
async function openChatView(serverId, sessionId) {
  // release WebView 吞 console：进聊天页卡住/回退时，靠这条桥把参数与错误写到
  // Rust 诊断日志页，才能区分「没进 openChatView」「invoke/Channel 缺失」「挂载抛错」。
  const report = (level, msg) => {
    try { window.PocketUI?.logWrite?.(level, String(msg)); } catch { /* 没有桥就忽略 */ }
  };
  report('info', `openChatView server=${serverId || '(空)'} session=${sessionId || '(空)'}`
    + ` invoke=${typeof window.__TAURI__?.core?.invoke} Channel=${typeof window.__TAURI__?.core?.Channel}`);
  // 一次落地从这里开始：盖上遮罩、拿到 epoch。下面任何出口都在 finally 里
  // 按 epoch 揭盖，不再干等 8s 兜底定时器。
  const { epoch } = landing.begin(serverId, sessionId);
  try {
    // 会话绑定单一权威源：点会话的这一刻就把机器+会话一次性报给原生壳。
    // 顶栏的平台图标/标题据此立即重画，不再靠 2 秒一轮的快照慢慢猜——
    // 快照只做冷启动兜底。改动要同步 tools/patch-android-gradle.mjs 的桥模板。
    try { window.PocketUI?.noteTarget?.(serverId, sessionId); } catch (e) { /* 没有原生桥时忽略 */ }
    // 原生聊天页打开的任何会话都要登记「最近看过」，和点抽屉会话走同一套账：
    // 切模式回原生若落地参数缺失会退化到 lastViewed()/fallbackSession()，
    // 这里不记，那条账就停在旧会话，表现为「当前会话不加载，切别条才显示」。
    noteViewed(serverId, sessionId);
    // Android 原生模式由 Kotlin NativeChatView 接管聊天画面，本地页只切视图。
    if (viewModeStore.get() === 'native') { showView('chat'); return; }
    // 网页模式不接管：会话由远程 DSH 页渲染。
  } catch (err) {
    console.error('[chat] 原生聊天加载失败', err);
    report('error', `[chat] 原生聊天加载失败：${err?.message ?? err}（stack=${String(err?.stack ?? '').slice(0, 300)}）`);
    viewModeStore.apply('web');
    updateModeBtn();
    showView('session');
    void resumeLast();
  } finally {
    landing.reveal(epoch);
    hideBootCover();
  }
}

/** 顶栏「原生 / 网页」模式按钮：文案显示「将要切到」的模式。 */
function updateModeBtn() {
  const btn = $('#modeBtn');
  if (!btn) return;
  const native = viewModeStore.get() === 'native';
  btn.textContent = native ? t('网页') : t('原生');
  btn.title = native ? t('切回网页版会话') : t('用本地原生页看会话（免下载远程整页）');
}

/** 切换模式：写 Rust 权威（Rust emit pocket://view-mode 回灌前端），切原生就开聊天页。 */
function toggleMode() {
  const next = viewModeStore.get() === 'native' ? 'web' : 'native';
  // 先本地 apply 立即反馈，再写 Rust 权威；Rust emit 回来同值不重复通知。
  viewModeStore.apply(next);
  void invoke('set_view_mode', { mode: next }).catch(() => { /* Rust 不可用时保留本地态 */ });
  updateModeBtn();
  if (next === 'native') {
    const viewed = lastViewed();
    if (viewed) void openChatView(viewed.serverId, viewed.sessionId);
    else { showView('session'); setNote(t('先从工作区挑一台电脑，再点一条会话')); }
  } else {
    showView('session');
    void resumeLast();
  }
}

/** 设置页只有一个入口：抽屉底部的那颗「设置」。 */
function openSettings() {
  cancelAutoResume();
  closeDrawer();
  showView('settings');
}

/** 设置页的返回：回到会话页。 */
function closeSettings() {
  showView('session');
  // 手机端只有一个 webview：进设置页时远程会话页已经不在屏上了，
  // 返回会话页必须把它接回来（接本机看过的最新那条；没有就停在空态让用户自己挑）。
  void resumeLast();
}

/** 启动时的「自动续上次会话」可以被用户打断：他一点抽屉或设置，就不再把他拽回去。
 *  没有这个开关时会出现「点了设置，过几百毫秒又被自动续会话顶回会话页」。 */
function cancelAutoResume() {
  autoResumeCancelled = true;
  if (autoResumeTimer) {
    clearTimeout(autoResumeTimer);
    autoResumeTimer = 0;
  }
}

/** 续上次的会话：只认「这台设备真看过」的那条。
 *  别的设备在别处开的会话不经过本机，擅自跳过去像被抢了屏幕；
 *  本机没看过任何会话时停空态，等用户自己挑。 */
async function resumeLast() {
  const viewed = lastViewed();
  if (!viewed) return false;
  const server = servers.find((s) => s.id === viewed.serverId);
  if (!server) return false;
  // 原生模式：不连远程整页，直接开本地聊天页。没有服务器记录也要能开——
  // 聊天页靠 id 转发，服务器是否在地址簿里由端点握手时报错。
  if (viewModeStore.get() === 'native') {
    void openChatView(viewed.serverId, viewed.sessionId);
    return true;
  }
  try {
    await connect(server);
    await invoke('open_session', { id: server.id, sessionId: viewed.sessionId });
    rememberLast({ serverId: server.id, sessionId: viewed.sessionId });
    activeSession = `${server.id}:${viewed.sessionId}`;
    return true;
  } catch (err) {
    // 记的会话可能已经被删或被归档：忘掉它，下次启动试更新的一条，别每次启动都失败一遍
    forgetViewed(viewed.serverId, viewed.sessionId);
    setNote(t('继续上次的会话失败：{err}', { err: err?.message ?? err }), true);
    return false;
  }
}

/** 一键分屏：把地址簿里的每台电脑各占一格横向铺开。
 *  已经在分屏里就变成「退出分屏」——同一个按钮，点一下开、再点一下关。 */
async function toggleSplit() {
  const btn = $('#splitBtn');
  if (btn) btn.disabled = true;
  try {
    if (splitLabels.length) {
      await invoke('split_exit');
      splitLabels = [];
      applySplitLayout({ labels: [], edges: [] });
      setNote('');
    } else {
      if (!servers.length) { setNote(t('先添加一台电脑再分屏'), true); return; }
      // 分屏与全览互斥：先收起全览（Rust 侧 enter_split 也会兜底一次）。
      if (overviewLabels.length) {
        await invoke('overview_exit');
        overviewLabels = [];
      }
      splitLabels = await invoke('split_all');
      if (splitLabels.length < servers.length) {
        setNote(t('已横排 {count} 台（上限 6 台，且要有地址）', { count: splitLabels.length }), true);
      } else {
        setNote('');
      }
    }
  } catch (err) {
    setNote(String(err?.message ?? err), true);
    splitLabels = [];
  } finally {
    if (btn) btn.disabled = false;
    syncSplitBtn();
  }
}

/** 按钮文案跟着分屏状态走；分屏中给个明显的「退出」语气。 */
function syncSplitBtn() {
  const btn = $('#splitBtn');
  if (!btn || btn.hidden) return;
  const on = splitLabels.length > 0;
  btn.textContent = on ? t('退出分屏（{count}）', { count: splitLabels.length }) : t('一键分屏');
  btn.classList.toggle('primary', on);
  btn.title = on
    ? t('回到单屏，只留当前这一台')
    : t('把地址簿里的电脑横排铺开（最多 6 台）');
}

/** 会话全览：把每台电脑上所有「进行中」的会话各铺一格，自动网格。
 *  开着时每轮同步发现新会话会自动加格（只加不删）；已在全览里就变成「退出全览」。 */
async function toggleOverview() {
  const btn = $('#overviewBtn');
  if (btn) btn.disabled = true;
  try {
    if (overviewLabels.length) {
      await invoke('overview_exit');
      overviewLabels = [];
      applySplitLayout({ labels: [], edges: [] });
      setNote('');
    } else {
      // 与分屏互斥：先收起分屏（Rust 侧 enter_overview 也会兜底一次）。
      if (splitLabels.length) {
        await invoke('split_exit');
        splitLabels = [];
      }
      overviewLabels = await invoke('overview_all');
      setNote('');
    }
  } catch (err) {
    setNote(String(err?.message ?? err), true);
    overviewLabels = [];
  } finally {
    if (btn) btn.disabled = false;
    // 全览会先自动退出分屏：两个按钮的文案必须一起复位，
    // 否则分屏按钮还写着「退出分屏（N）」而实际已经回到单屏。
    syncSplitBtn();
    syncOverviewBtn();
  }
}

/** 按钮文案跟着全览状态走。 */
function syncOverviewBtn() {
  const btn = $('#overviewBtn');
  if (!btn || btn.hidden) return;
  const on = overviewLabels.length > 0;
  btn.textContent = on ? t('退出全览（{count}）', { count: overviewLabels.length }) : t('会话全览');
  btn.classList.toggle('primary', on);
  btn.title = on ? t('回到单屏，收起所有会话格子') : t('把进行中的会话各铺一格');
}

/** 全览布局由 Rust 广播：edges 是 cols-1 条列边界，行高等分。
 *  把手沿用分屏那一套（全高竖条跨所有行），只是拖拽改发 overview_resize。 */
function applyOverviewLayout(payload) {
  const labels = Array.isArray(payload?.labels) ? payload.labels : [];
  const edges = Array.isArray(payload?.edges) ? payload.edges.filter(Number.isFinite) : [];
  const gap = Number(payload?.gap) > 0 ? Number(payload.gap) : 10;
  const minCell = Number(payload?.minCell) > 0 ? Number(payload.minCell) : 120;
  splitLayout = { labels, edges, gap, minCell };
  overviewLabels = labels;
  splitLabels = [];
  resizeCommand = 'overview_resize';
  syncSplitBtn();
  syncOverviewBtn();
  renderSplitHandles();
}

/** 首屏/重连时向 Rust 捞回权威全览状态（从远端页回列表时本地状态已丢）。 */
async function syncOverviewLayout() {
  try {
    overviewLabels = await invoke('overview_state');
  } catch { /* 老版本没有这个命令 */ }
  syncOverviewBtn();
  try {
    const payload = await invoke('overview_layout');
    if (Array.isArray(payload?.labels) && payload.labels.length) applyOverviewLayout(payload);
  } catch { /* 老版本没有这个命令 */ }
}

/** 分屏布局由 Rust 广播（pocket://split-layout）：edges 是归一化边界，
 *  gap / minCell 跟着包带来，前端不另写一份常量。 */
let splitLayout = { labels: [], edges: [], gap: 10, minCell: 120 };
let splitDrag = null;
let splitResizeQueued = false;
let splitResizeNext = null;

/** 把手节点复用而不是重建：拖到一半重建会丢掉 pointer capture，手势就断了。 */
function renderSplitHandles() {
  const root = $('#splitHandles');
  if (!root) return;
  const { labels, edges, gap } = splitLayout;
  const width = window.innerWidth;
  // 分屏是 N 列（N-1 条边界），全览是 cols×rows 网格（cols-1 条竖向边界）：
  // 两种布局共用同一套把手，边界条数直接由 edges 给出，不再假设等于格子数-1。
  const active = labels.length > 1 && edges.length > 0;
  root.classList.toggle('active', active);
  root.style.setProperty('--split-gap', `${gap}px`);
  const wanted = active ? edgesToHandles(edges, width) : [];
  const handles = [...root.querySelectorAll('.split-handle')];
  while (handles.length > wanted.length) handles.pop().remove();
  while (handles.length < wanted.length) {
    const h = el('div', { class: 'split-handle' });
    h.addEventListener('pointerdown', onSplitHandleDown);
    root.append(h);
    handles.push(h);
  }
  handles.forEach((h, i) => {
    h.dataset.index = String(wanted[i].index);
    // 正在拖的那条把手以本地跟手位置为准：Rust 广播回来比 pointermove 慢一拍，
    // 强行覆盖会让把手回跳。其余边界（含窗口 resize）仍以权威布局对齐。
    if (splitDrag && wanted[i].index === splitDrag.index) return;
    h.style.left = `${wanted[i].x}px`;
  });
}

function applySplitLayout(payload) {
  const labels = Array.isArray(payload?.labels) ? payload.labels : [];
  const edges = Array.isArray(payload?.edges) ? payload.edges.filter(Number.isFinite) : [];
  const gap = Number(payload?.gap) > 0 ? Number(payload.gap) : 10;
  const minCell = Number(payload?.minCell) > 0 ? Number(payload.minCell) : 120;
  splitLayout = { labels, edges, gap, minCell };
  splitLabels = labels;
  resizeCommand = 'split_resize';
  syncSplitBtn();
  syncOverviewBtn();
  renderSplitHandles();
}

/** 首屏/重连时向 Rust 捞回权威布局（从远端页回列表时本地状态已丢）。 */
async function syncSplitLayout() {
  try { applySplitLayout(await invoke('split_layout')); } catch { /* 老版本没有这个命令 */ }
}

function onSplitHandleDown(e) {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const { edges, minCell } = splitLayout;
  const index = Number(e.currentTarget.dataset.index);
  if (!Number.isInteger(index) || index < 0 || index >= edges.length) return;
  splitDrag = {
    index, edges: edges.slice(), pointerId: e.pointerId, handle: e.currentTarget,
    minFraction: Math.min(minCell / Math.max(window.innerWidth, 1), 0.45),
    fraction: edges[index],
  };
  e.currentTarget.classList.add('dragging');
  // 原生子 webview 盖在主窗口上，捕获能让拖出 10px 缝之后事件仍回到同一个把手。
  try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* 捕获不到就靠窗口事件兜底 */ }
  e.preventDefault();
}

function onSplitHandleMove(e) {
  const d = splitDrag;
  if (!d) return;
  // 跨原生 view 时 pointerup 可能丢：鼠标已松开就自愈结束拖动。
  if (e.pointerType === 'mouse' && e.buttons === 0) { endSplitDrag(); return; }
  const width = window.innerWidth;
  const fraction = clampFraction(d.edges, d.index, pixelToFraction(e.clientX, width), d.minFraction);
  d.fraction = fraction;
  d.handle.style.left = `${fraction * width}px`;
  queueSplitResize(d.index, fraction);
}

function endSplitDrag() {
  const d = splitDrag;
  if (!d) return;
  splitDrag = null;
  d.handle.classList.remove('dragging');
  try { d.handle.releasePointerCapture?.(d.pointerId); } catch { /* 已经自动释放 */ }
  if (Number.isFinite(d.fraction)) queueSplitResize(d.index, d.fraction);
}

/** 每帧最多发一次 IPC；Rust 是钳制与重排的唯一真源，广播回来再对齐。 */
function queueSplitResize(index, fraction) {
  splitResizeNext = { index, fraction };
  if (splitResizeQueued) return;
  splitResizeQueued = true;
  requestAnimationFrame(async () => {
    splitResizeQueued = false;
    const job = splitResizeNext;
    splitResizeNext = null;
    if (!job) return;
    try {
      const payload = await invoke(resizeCommand, job);
      if (resizeCommand === 'overview_resize') applyOverviewLayout(payload);
      else applySplitLayout(payload);
    } catch { /* 老版本没有这个命令 */ }
  });
}

// 拖动手势的 move/up 挂在窗口上：指针捕获后事件仍会冒泡到这里，
// AppKit 的 mouseDown 跟踪也会把 dragged/mouseUp 送回命中的主窗口 WebView。
addEventListener('pointermove', onSplitHandleMove);
addEventListener('pointerup', endSplitDrag);
addEventListener('pointercancel', endSplitDrag);
addEventListener('blur', endSplitDrag);
addEventListener('resize', renderSplitHandles);

/** 保存一条记录并立刻探测：Rust 侧会给新记录分配 id，这里按地址找回它。 */
async function saveAndProbe(server) {
  servers = await invoke('save_server', { server });
  render();
  const saved = servers.find((x) => x.lanUrl === server.lanUrl && x.wanUrl === server.wanUrl && x.tailcatUrl === server.tailcatUrl);
  if (saved) void probeOne(saved.id);
}

async function removeServer(s) {
  // 同理不用 confirm()：第一次点改成「再点一次删除」，3 秒后还原。
  const btn = document.querySelector(`[data-del="${s.id}"]`);
  if (!btn || btn.dataset.armed !== '1') {
    if (btn) {
      btn.dataset.armed = '1';
      btn.textContent = t('再点一次删除');
      setTimeout(() => { if (btn.dataset.armed === '1') { btn.dataset.armed = ''; btn.textContent = t('删除'); } }, 3000);
    }
    return;
  }
  servers = await invoke('delete_server', { id: s.id });
  render();
}

function openEditor(seed) {
  editing = seed ?? { id: '', name: '', lanUrl: '', lanPin: '', wanUrl: '', wanPin: '', tailcatUrl: '' };
  const f = $('#form');
  for (const k of ['name', 'lanUrl', 'lanPin', 'wanUrl', 'wanPin', 'tailcatUrl']) f.elements[k].value = editing[k] ?? '';
  $('#editorTitle').textContent = editing.id ? t('编辑电脑') : t('添加电脑');
  $('#editor').showModal();
  syncShellContext();
}

$('#form').addEventListener('submit', async (e) => {
  if (e.submitter?.value === 'cancel') return;
  const f = $('#form');
  const data = {
    id: editing?.id || '',
    name: f.elements.name.value.trim() || t('我的电脑'),
    lanUrl: f.elements.lanUrl.value.trim(),
    lanPin: f.elements.lanPin.value.trim(),
    wanUrl: f.elements.wanUrl.value.trim(),
    wanPin: f.elements.wanPin.value.trim(),
    tailcatUrl: f.elements.tailcatUrl.value.trim(),
  };
  if (!data.lanUrl && !data.wanUrl && !data.tailcatUrl) { e.preventDefault(); alert(t('内网、中转、Tailcat 至少填一个')); return; }
  await saveAndProbe(data);
});

/** 分屏/会话全览只对桌面端（macOS / Windows / Linux 窗口）有意义：手机端整机只有一个
 *  WebView，同一时刻只能显示一页，没有「并排」这回事。平台以 Rust 侧的编译目标为准——
 *  横屏模式会把 UA 换成桌面 UA，靠 navigator.userAgent 会把 Android 误判成 Windows。 */
async function syncSplitVisibility() {
  const btn = $('#splitBtn');
  const ovBtn = $('#overviewBtn');
  if (!btn) return;
  let platform = '';
  try { platform = await invoke('app_platform'); } catch { /* 浏览器预览时没有 IPC */ }
  const desktop = platform === 'macos' || platform === 'windows' || platform === 'linux';
  btn.hidden = !desktop;
  if (ovBtn) ovBtn.hidden = !desktop;
  if (!desktop) return;
  // 分屏状态以 Rust 侧为准：从远端页面点「设置」回到列表页时，
  // 前端是重新加载的，本地变量不知道还在不在分屏里。
  try {
    splitLabels = await invoke('split_state');
  } catch { /* 老版本没有这个命令 */ }
  syncSplitBtn();
  syncOverviewBtn();
  await syncSplitLayout();
  // 全览状态同样以 Rust 侧为准：两者互斥，谁开着就由谁铺把手。
  await syncOverviewLayout();
}

$('#scanBtn').addEventListener('click', () => startScan());
// 安卓原生设置页的「扫码添加」走这里：原生壳在页面之上，只有页面自己能开这个
// <dialog>。名字固定，MainActivity.scanAdd 直接 eval 它。
window.__pocketScanAdd = () => { openEditor(); startScan(); };
$('#splitBtn').addEventListener('click', () => void toggleSplit());
$('#overviewBtn').addEventListener('click', () => void toggleOverview());

// 断网、切 Wi-Fi、开热点都会改变「能不能连内网」，跟着重新判定
addEventListener('online', () => syncLanCapable('online'));
addEventListener('offline', () => syncLanCapable('offline'));
if (navigator.connection?.addEventListener) {
  navigator.connection.addEventListener('change', () => syncLanCapable('connection'));
}

// 键盘也能用：没有相机、鼠标够不着的时候，Enter 直接打开第一台电脑
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Enter' || ev.isComposing) return;
  if ($('#editor').open || $('#scanner').open) return;
  const first = servers[0];
  if (first) { ev.preventDefault(); void connect(first); }
});

async function startScan() {
  $('#scanner').showModal();
  syncShellContext();
  const video = $('#video');
  const hint = $('#scanHint');
  let stream;
  let stopped = false;
  // 这两个按钮必须在申请相机之前绑好：相机打不开时（没有权限、没摄像头、
  // 桌面端窗口不该拿相机）用户仍然要用「用这段配置」和「取消」。
  const stop = () => {
    if (stopped) return;
    stopped = true;
    stream?.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
    $('#scanner').close();
  };
  $('#scanCancel').onclick = stop;
  $('#pasteOk').onclick = async () => {
    const parsed = parseQr($('#pasteQr').value);
    if (!parsed) { hint.textContent = t('这段内容不是 DSH Pocket 的配置，检查一下'); return; }
    stop();
    await saveAndProbe(parsed);
  };
  // 改前只有点「取消」才释放相机：按 Esc 或点遮罩关掉 dialog 时相机流一直活着，
  // 指示灯常亮、白耗电。dialog 的 close 事件覆盖所有关闭方式。
  // 用 onclose 赋值而不是 addEventListener：每次点「扫码」都会走一遍 startScan，
  // addEventListener 会让监听器一轮轮累积（N 次扫码 = N 个监听器，各自闭包持有
  // 已经失效的 stream）；赋值语义天然覆盖上一个，不会涨。
  $('#scanner').onclose = () => {
    if (!stopped) { stopped = true; stream?.getTracks().forEach((t) => t.stop()); video.srcObject = null; }
  };

  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
  } catch (err) {
    hint.textContent = t('打不开相机（{err}），把二维码内容粘到下面就行。', { err: err.message || err });
    return;
  }
  video.srcObject = stream;
  await video.play();

  // jsQR 约 120 KB，点「扫码」时才下载；首次导入后浏览器会缓存模块，第二次点不再走网络。
  let decode;
  try {
    const mod = await import('jsqr');
    decode = mod.default ?? mod;
  } catch (err) {
    hint.textContent = t('扫码组件没加载出来（{err}），把二维码内容粘到下面就行。', { err: err.message || err });
    return;
  }

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  // 降采样到 320 宽再解码：1080p 全帧 getImageData 一次就是 8.3 MB，
  // 60fps 折合约 500 MB/s 内存带宽；而二维码在取景框里占的像素远大于
  // 解码所需，缩到 320 宽识别率不降，单帧解码时间从 50~150ms 掉到个位数毫秒。
  const DECODE_W = 320;
  // 每帧都解码没有意义：jsQR 本身就要 50~150ms，远超 16.7ms 帧预算，
  // 用 rAF 逐帧只会把 UI 线程彻底堵死。改成每 120ms 试一次。
  const DECODE_INTERVAL_MS = 120;

  const tick = async () => {
    // 弹窗被关掉（Esc / 遮罩 / 取消）就停，并确保相机真的释放
    if (stopped || !$('#scanner').open) { stop(); return; }
    if (video.readyState === video.HAVE_ENOUGH_DATA && video.videoWidth > 0) {
      const ratio = video.videoHeight / video.videoWidth;
      const w = Math.min(DECODE_W, video.videoWidth);
      const h = Math.round(w * ratio) || DECODE_W;
      canvas.width = w; canvas.height = h;
      ctx.drawImage(video, 0, 0, w, h);
      const img = ctx.getImageData(0, 0, w, h);
      const code = decode(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
      if (code?.data) {
        const parsed = parseQr(code.data);
        if (parsed) {
          stop();
          await saveAndProbe(parsed);
          return;
        }
        hint.textContent = t('这不是 DSH Pocket 的二维码，换一个试试');
      }
    }
    if (stopped) return;
    setTimeout(() => { void tick(); }, DECODE_INTERVAL_MS);
  };
  setTimeout(() => { void tick(); }, 0);
}

// 页脚：版本号 + 手动检查更新 +（Android 才有）横竖屏切换
async function showVersion() {
  let v = '0.1.0';
  try { v = await invoke('app_version'); } catch { /* 浏览器里预览时没有 IPC */ }
  appVersion = v;
  // 竖条在 mount 时已画过版本：拿到真实版本后同步按钮文字，不必重挂整条抽屉。
  const railVer = document.querySelector('[data-pocket-rail] .dsh-drawer-rail-version');
  if (railVer) railVer.textContent = v;
  // 这一行左边是「检查更新」，右边只放版本号本身，别重复写「版本」二字
  $('#verLine').textContent = v;
  $('#updBtn').onclick = (ev) => { ev.preventDefault(); void checkUpdate(true); };
  // 抽屉底部的版本号兼「检查更新」：手机大多数时间在会话页，抽屉才是随手能点到的地方，
  // 让人为了看一眼有没有新版专门进设置页没有必要。
  const foot = $('#footVer');
  if (foot) {
    foot.textContent = v;
    // 点版本号当场给结论：以前只在页脚写一行「已是最新版本」，那行在设置页里，
    // 从会话页抽屉点的人根本看不到，体感就是「点了没反应」。
    // 结论写在版本号**旁边**（主题色），版本号本身不动：用户点的是它，
    // 把它自己改成结论再换回来，会出现「闪一下又变回去」的错觉。
    const verNote = $('#footVerNote');
    let verNoteTimer = 0;
    const showVerNote = (msg, bad = false) => {
      if (!verNote) return;
      verNote.textContent = msg;
      verNote.hidden = false;
      verNote.classList.toggle('bad', bad);
      if (verNoteTimer) clearTimeout(verNoteTimer);
      verNoteTimer = setTimeout(() => {
        verNoteTimer = 0;
        verNote.hidden = true;
        verNote.classList.remove('bad');
      }, 4000);
    };
    foot.onclick = async (ev) => {
      ev.preventDefault();
      if (foot.dataset.busy === '1') return;
      foot.dataset.busy = '1';
      showVerNote(t('检查中…'));
      let verdict = t('最新');
      let tone = 'ok';
      try {
        // 手动点版本号就是「我现在就要结果」：先清掉「稍后提醒」的记忆，
        // 否则之前点过「稍后」会让这次检查只写一行字、不弹更新窗口，
        // 体感就是「点版本号不会跳更新了」。
        dismissed.clear();
        const r = await checkUpdate(true);
        if (r === 'latest') verdict = t('已是最新');
        else if (r === 'no-package') verdict = '';
        else if (r === 'no-server') { verdict = t('没配更新服务器'); tone = 'bad'; }
        else if (r === 'error') { verdict = t('检查失败'); tone = 'bad'; }
        else verdict = '';
      } finally {
        foot.dataset.busy = '';
      }
      // 有更新时 checkUpdate 会自己弹更新窗口，这里不再补一句结论。
      if (verdict) showVerNote(verdict === t('已是最新') ? t('已是最新版本') : verdict, tone === 'bad');
      else if (verNote) verNote.hidden = true;
    };
  }

  // 屏幕方向与任务通知两行已经从本地页撤掉：安卓上它们由原生设置页承担
  // （Kotlin 的 SettingsView，见 docs/方案/2026-11-15-安卓原生化壳.md）。
  // 一页两套壳同一件事，用户看到的是两个开关、两份状态。
}
// 有更新就弹窗：定时检查与手动检查共用。同一个版本关掉后不再反复弹。
const dismissed = new Set();
let updInfo = null;
function openUpdDlg(info) {
  const dlg = document.querySelector('#updDlg');
  if (!dlg) return false;
  updInfo = info;
  document.querySelector('#updVer').textContent = `${info.latest}`;
  document.querySelector('#updNotes').textContent = info.notes
    ? t('{notes}（当前 {current}）', { notes: info.notes, current: info.current })
    : t('当前版本 {current}，下载安装后即可用新版本。', { current: info.current });
  if (!dlg.open) dlg.showModal();
  syncShellContext();
  return true;
}
setUpdHandler((info) => {
  // 抽屉底部的版本号顺手点亮：用户关掉弹窗后还能看见「有新版本」这条线索。
  $('#footVer')?.classList.add('has');
  if (dismissed.has(info.latest)) return false;
  return openUpdDlg(info);
});
document.querySelector('#updLater').onclick = () => {
  if (updInfo) dismissed.add(updInfo.latest);
  document.querySelector('#updDlg').close();
};
document.querySelector('#updNow').onclick = async () => {
  const info = updInfo;
  document.querySelector('#updDlg').close();
  if (info) await downloadAndInstall(info);
};

// 语言偏好先落地，再跑首屏 render，避免静态文案先闪一串中文再切。
await initLanguage();
// 首屏只跑一轮：syncLanCapable 里已经会 refresh，改成「等它跑完再决定要不要补一次」。
// 改前这里是 set_lan_capable → refresh → 末尾又一个 refresh，首屏白跑 3 次
// 全量 render + 6 次 IPC。
await showVersion();
try {
  await invoke('set_lan_capable', { capable: lanCapable() !== false });
} catch {
  /* 非 Tauri 环境下忽略 */
}
// 单条命令失败不能让整页变成静态壳：后面还有全部按钮绑定。
try {
  await refresh();
} catch (err) {
  console.error('[boot] 首屏地址簿刷新失败，继续绑定交互', err);
}
// Rust 侧一启动就拉一轮所有机器的会话，但那一次 emit 可能早于本地页挂监听：
// 这里主动取一次快照，抽屉第一次拉开就是全的（之后靠 pocket://sessions 增量）。
// 原生聊天页的兜底链也要读这份快照——网页模式下 WebView 停在远程页、本地抽屉不开，
// 若不在这里写回 sessionsData，切原生落地时 fallbackSession() 扫的还是初始空数组。
// 存成 promise：网页模式不阻塞首屏，只有原生 chat 没带落地参数时才 await。
const sessionsGenBoot = ++sessionsGen;
const sessionsSnapshot = invoke('sessions_refresh')
  .then((payload) => { applySessions(payload, sessionsGenBoot); return payload; })
  .catch(() => null);
// 分屏按钮只给桌面端显示；同时把 Rust 侧的分屏状态捞回来（从远端页回列表时本地状态已丢）
void syncSplitVisibility();
// App 启动就停在会话页：有上次的会话就直接接上，没有就显示会话页的空态。
// 远程页点「设置」时壳会把本页导航成 `?pocket_view=settings`：
// 一落地就直接切到设置页，并且**不许再自动续会话**（那正是「点设置又被弹回会话」）。
const bootView = new URLSearchParams(location.search).get('pocket_view');
// 视图模式的唯一权威在 Rust settings.json：网页模式下 WebView 停在远程页，本地页的
// localStorage 根本加载不到，只有壳侧那份持久。启动先读回来同步进本地页，
// 顶栏按钮与原生聊天页才有一致的模式判断。读不到（非 Tauri / 老版本壳）就沿用本地值。
try {
  const authoritative = await invoke('get_view_mode');
  if (authoritative === 'native' || authoritative === 'web') {
    viewModeStore.apply(authoritative);
    // 仅写兼容缓存：非 Tauri 环境（开发/单测）兜底，决策不再读它。
    writeViewMode(authoritative);
  }
} catch {
  /* 非 Tauri 环境用权威存储缺省 web */
}
// 三件事的优先级：壳给的跳转参数 > 上次退出时停的那一屏 > 会话页。
const savedView = (() => { try { return localStorage.getItem(VIEW_KEY); } catch (e) { return null; } })();
const startView = bootView === 'settings' || bootView === 'add' ? 'settings'
  : bootView === 'chat' ? 'chat'
  : savedView === 'settings' ? 'settings' : 'session';
// 先补记旧版本留下的 lastSession，再判断「这台设备看过什么」——
// 原生聊天页要靠它兜底，必须早于下面的 chat 启动判定，否则刚补记的条目来不及被看到。
seedViewers();
// 顶栏模式按钮：缺省 web，保持既有网页版行为；记住用户选择。
updateModeBtn();
// ?pocket_view=chat 是壳切原生时给的落地参数。壳已从远程页 eval 出当前会话，
// 经 pocket_server / pocket_session 带过来；有就直接开原生聊天页，**不 connect 远程整页**。
// 落地参数缺失时按 lastViewed → sessionsData 兜底，保证原生页不空着。
if (startView === 'chat') {
  const bootParams0 = new URLSearchParams(location.search);
  const landServer = bootParams0.get('pocket_server');
  const landSession = bootParams0.get('pocket_session');
  if (landServer && landSession) {
    // 壳已从远程页 eval 出当前会话，落地参数最准；不等快照，直接开。
    try { history.replaceState(null, '', location.pathname); } catch {}
    void openChatView(landServer, landSession);
  } else {
    // 没带落地参数（eval 拿 sid 失败的旧壳 / 冷启动）：等会话快照到位再兜底，
    // 否则 fallbackSession() 扫的会是初始空数组，原生页必然空态。
    await sessionsSnapshot;
    const target = fallbackSession();
    if (target) void openChatView(target.serverId, target.sessionId);
    else { showView('session'); setNote(t('先从工作区挑一台电脑，再点一条会话')); }
  }
} else {
  showView(startView);
}
// 设置页里没有「自动续会话」这回事：一进就等于用户当场把续会话取消掉。
if (startView !== 'session') cancelAutoResume();
// 远程页抽屉底部的版本号把用户带到这里（`?pocket_view=update`）：立刻查一次更新。
// 检查本身仍在本地页做——清单校验走 Rust 的 fetch_text，远程页拿不到这个能力。
if (bootView === 'update') {
  setTimeout(() => { void checkUpdate(true); }, 400);
}
// 远程页抽屉里点了「别的电脑的会话」：手机只有一个 webview，远程页不能自己
// `location.href` 跳过去——那样既绕过了壳的线路选择，又可能拿着一条过期线路的
// PIN 去敲门（浏览器里就是「要输密码 / 尝试次数过多」，而且跳到密码页后就回不来了）。
// 所以远程页只把「去哪台、看哪条」交给本地页，由壳 `connect`（会验 PIN、会换线）
// 再打开那条会话。
const bootParams = new URLSearchParams(location.search);
const bootServer = bootParams.get('pocket_server');
const bootSession = bootParams.get('pocket_session');
// 原生聊天页落地（?pocket_view=chat 且模式为 native）已在上面直接 openChatView，
// 绝不能再走下面的 connect 远程整页——那正是「切原生却看到浏览器网页版」的病根。
if (bootServer && !(startView === 'chat' && viewModeStore.get() === 'native')) {
  // 参数用过就从地址栏抹掉：刷新页面不该再跳一次。
  try { history.replaceState(null, '', location.pathname); } catch {}
  // 从远程页切过来时先盖住旧画面，别让用户先看到上一台的最后画面或本地会话列表。
  showBootCover(t('正在切换…'));
  void (async () => {
    await refresh();
    const target = servers.find((s) => s.id === bootServer);
    if (!target) {
      showView('session');
      setNote(t('那台电脑已经不在地址簿里了'), true);
      hideBootCover();
      return;
    }
    cancelAutoResume();
    showView('session');
    // 先把会话登记进 pending：Rust 的 connect 会立刻导航，晚一拍登记就赶不上
    // 目标页的 on_page_load，用户会停在首页。
    if (bootSession) {
      rememberLast({ serverId: target.id, sessionId: bootSession });
      noteViewed(target.id, bootSession);
      try { await invoke('open_session', { id: target.id, sessionId: bootSession }); } catch (err) {
        setNote(t('打不开那条会话：{err}', { err }), true);
        hideBootCover();
        return;
      }
    }
    await connect(target);
    hideBootCover();
  })();
}

// seedViewers 已提前到 chat 启动判定之前；这里只用补记后的结果更新「继续上次」按钮。
const viewed = lastViewed();
const resumeBtn = $('#sessionResume');
if (resumeBtn) resumeBtn.hidden = !viewed;
if (viewed && startView === 'session' && !bootView && !bootServer) {
  // 等一拍再连：冷启动时用户往往第一下就去点「设置」或抽屉，
  // 那一拍里被取消掉，就不会出现「刚进设置页又被顶回会话」。
  autoResumeTimer = setTimeout(() => {
    autoResumeTimer = 0;
    if (!autoResumeCancelled) void resumeLast();
  }, 800);
}

// Rust 侧后台轮询会推线路状态
if (window.__TAURI__?.event) {
  // 视图模式权威变化：Rust set_view_mode_inner 写盘后广播，前端三处判断统一读 store。
  // 这样 Kotlin 顶栏、本地页按钮、原生聊天页不会再各读一份过期镜像。
  window.__TAURI__.event.listen('pocket://view-mode', (e) => {
    viewModeStore.apply(e.payload?.mode);
    updateModeBtn();
  });
  window.__TAURI__.event.listen('pocket://status', (e) => {
    statusMap = e.payload ?? {};
    render();
    // 共享抽屉只更新机器行的线路与心跳，不整列重建。
    Drawer.updateStatus(statusMap);
    kickFallback();
  });
  // 连接过程的每一步（探测内网 / 内网不通 / 探测公网 / 正在打开）
  window.__TAURI__.event.listen('pocket://progress', (e) => {
    const { id, text } = e.payload ?? {};
    if (!id || !text) return;
    const prev = conn[id];
    if (prev?.done || prev?.error) return;
    conn[id] = { text };
    render();
  });
  // 分屏建立/退出时 Rust 会广播实际铺开的格子，前端据此同步按钮文案
  window.__TAURI__.event.listen('pocket://split', (e) => {
    splitLabels = Array.isArray(e.payload?.labels) ? e.payload.labels : [];
    syncSplitBtn();
    if (!splitLabels.length) applySplitLayout({ labels: [], edges: [] });
  });
  window.__TAURI__.event.listen('pocket://split-layout', (e) => applySplitLayout(e.payload));
  // 会话全览：Rust 广播铺开的格子与网格列宽，本地页据此同步按钮与把手。
  window.__TAURI__.event.listen('pocket://overview', (e) => {
    overviewLabels = Array.isArray(e.payload?.labels) ? e.payload.labels : [];
    syncOverviewBtn();
    if (!overviewLabels.length) applySplitLayout({ labels: [], edges: [] });
  });
  window.__TAURI__.event.listen('pocket://overview-layout', (e) => applyOverviewLayout(e.payload));
  // 抽屉数据：Rust 每 10 秒聚合一次各机器的插件快照，内容变了才推；抽屉开着就重画
  window.__TAURI__.event.listen('pocket://sessions', (e) => {
    // SSE 是服务端实时推送，比任何在途的 refresh 回包都新：用最大代次覆盖。
    const seq = Number(e.payload?.eventSeq || 0);
    if (!nextSeenEventSeq('sessions', seq)) return;
    if (applySessions(e.payload, ++sessionsGen)) Drawer.update(sessionsData);
  });
}

// 抽屉入口：按钮开、遮罩/关闭/Esc 收
/** 页脚左边的抽屉入口：同一个按钮负责开与关（用户要的是「点击展开收起」）。 */
function toggleDrawer() {
  const drawer = $('#drawer');
  if (!drawer) return;
  if (!drawer.hidden) closeDrawer();
  else openDrawer();
}

// 会话页空态 → 打开抽屉挑电脑；「继续上次」只在有记录时出现。
$('#sessionPick')?.addEventListener('click', () => {
  // 空地址簿先去设置页加电脑；有电脑才开抽屉挑会话。
  if (!servers.length) openSettings();
  else openDrawer();
});
$('#sessionResume')?.addEventListener('click', () => { void resumeLast(); });
// 顶栏模式切换 + 原生聊天页的抽屉入口（和会话页底栏那颗等价）。
$('#modeBtn')?.addEventListener('click', toggleMode);
$('#chatDrawer')?.addEventListener('click', openDrawer);
// 设置只有一条入口：抽屉底部。返回键回会话页。
$('#settingsBack')?.addEventListener('click', closeSettings);
$('#drawerSettings')?.addEventListener('click', openSettings);
$('#footDrawer')?.addEventListener('click', toggleDrawer);
$('#drawerMask')?.addEventListener('click', closeDrawer);
$('#drawerClean')?.addEventListener('click', () => drawerHost.refreshSessions());
// 手动翻面日夜：写 html 属性覆盖，系统主题一变立刻撤掉，重新跟随系统。
// 本地页的页面本身不重载，只换 CSS 变量；远程 DSH 页不在这里碰。
const themeMQ = window.matchMedia?.('(prefers-color-scheme: dark)');
// 手动翻面日夜：写 html 属性覆盖，系统主题一变立刻撤掉，重新跟随系统。
// 提成了函数：共享竖条的主题键走 adapter.setTheme 直接调它，不再依赖
// #drawerTheme 这个已被共享抽屉渲染替换掉的元素。
function toggleTheme() {
  const root = document.documentElement;
  // 没有覆盖时取系统当前值当起点，再翻面。否则在深色系统里第一次点会写成 dark，
  // 画面纹丝不动，用户以为按钮坏了。
  const current = root.dataset.themeOverride
    ? root.dataset.themeOverride === 'dark'
    : Boolean(themeMQ?.matches);
  root.dataset.themeOverride = current ? 'light' : 'dark';
  const svg = $('#drawerTheme svg');
  if (svg) {
    const dark = root.dataset.themeOverride === 'dark';
    svg?.querySelector('.theme-sun-core')?.setAttribute('style', dark ? 'display:none' : '');
    svg?.querySelector('.theme-sun-rays')?.setAttribute('style', dark ? 'display:none' : '');
    svg?.querySelector('.theme-moon')?.setAttribute('style', dark ? '' : 'display:none');
  }
}
$('#drawerTheme')?.addEventListener('click', toggleTheme);
themeMQ?.addEventListener?.('change', () => {
  delete document.documentElement.dataset.themeOverride;
});
// Esc：先收抽屉，再收设置页（手机外接键盘 / 桌面端调试都能用）。
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || $('#licenseDialog')?.open) return;
  if ($('#drawer') && $('#drawer').classList.contains('is-open')) { closeDrawer(); return; }
  if ($('#settings') && !$('#settings').hidden) closeSettings();
});

// 前后台感知：窗口不可见时告诉 Rust 停掉后台探测，回到前台立刻恢复。
// 改前看门狗没有任何可见性判断，App 切到后台/锁屏后仍每 10 秒发一轮 HTTP。
const syncPollingPaused = () => {
  invoke('set_polling_paused', { paused: document.hidden }).catch(() => {});
};
document.addEventListener('visibilitychange', syncPollingPaused);
syncPollingPaused();

// Kotlin 原生抽屉/「跑完」通知在 native 模式点会话时经 evalScript 调它开本地聊天页，
// 不再走 shell.openSession 的远程整页导航（那样会回网页）。挂模块顶层而不是 openDrawer
// 里——通知弹窗可能在没开过抽屉时就出现，桥必须一直存在。openChatView 是函数声明、
// 已提升，这里引用安全；参数原样透传，模式权威仍在 Rust settings.json。
window.__pocketOpenChatView = (serverId, sessionId) => { void openChatView(serverId, sessionId); };

// 首屏已经画出来了，把窗口亮出来（窗口以 visible:false 启动，避免白闪）
invoke('show_main').catch(() => {});

// 自动检查更新：改前传的是 10 分钟，配合 visibilitychange 实测能到 200+ 次/天。
// 现在交给 update.js 的默认 6 小时（前台恢复时最多再补一次，见 startAutoCheck）。
void startAutoCheck();
// 打开 App 就查一次更新：以前只在 6 小时轮询里查，用户装完新版后要等很久
// 才会看到「有新版本」。延后 1.5 秒让首屏先画完，查到了才弹窗，不打扰启动。
setTimeout(() => { void checkUpdate(false); }, 1500);
