// DSH Pocket App 前端：地址簿（内网 + 公网双地址）、扫码添加、连接与线路状态。
// 连接逻辑在 Rust 侧（probe / connect / 后台轮询回切），这里只负责 UI 与扫码。
// jsQR 改成动态 import：它只在点「扫码」时用得上，静态引入会让每个用户
// 首屏都下载并解析约 120 KB（压缩后 ~40 KB）的解码器。见 startScan()。
import { checkUpdate, downloadAndInstall, setUpdHandler, startAutoCheck } from './update.js';
import { effectiveStatus, webviewProbe, FALLBACK_TTL_MS } from './probe-fallback.js';
import { lineCells } from './line-cells.js';
import { pixelToFraction, edgesToHandles, clampFraction } from './split-layout.js';
import { allowedOriginsOf, embedKey, embedSrc, parseEmbedMessage, pickEmbed, planEmbeds, proxyEmbedTargets } from './shell-embed.js';

const invoke = window.__TAURI__?.core?.invoke ?? (() => Promise.reject(new Error('不在 Tauri 里运行')));

const $ = (sel) => document.querySelector(sel);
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


/* ---------------- 嵌入模式（iframe 池） ----------------
   手机端每台电脑一个 iframe，切机器只切 visibility：原生 open_view 在移动端
   只能 navigate，等于整页重载（会话、草稿、SSE 全丢）。桌面端不开——那里有
   真正的多 webview 分屏。纯逻辑在 shell-embed.js，这里只管 DOM 与消息。 */

const EMBED_KEY = 'pocket.embedShell.v2';
const EMBED_CAPACITY = 3;
const isMobileShell = /android|iphone|ipad|ipod/i.test(navigator.userAgent);

let embedOn = false;
try { embedOn = localStorage.getItem(EMBED_KEY) === '1'; } catch { /* 隐私模式下拿不到，保持默认 */ }

/** 面板页（由 Rust 从 127.0.0.1 伺服）会在 HTML 里注入这个标记。
 *  它和本地页不同源，localStorage 各自独立：面板存在的唯一目的就是嵌入，
 *  所以在这里强制打开，否则搬过去反而没有嵌入。 */
const ON_LOOPBACK_PANEL = Boolean(window.__POCKET_PANEL__);
if (ON_LOOPBACK_PANEL) embedOn = true;

/** 面板页探测失败时写进「本地页」这个 origin 的开关：下次别再往那边跳。 */
const PANEL_OFF_KEY = 'pocket.loopbackPanel';

/** 每台机器在本机反代上的端口（Rust `embed_proxy_state` 给）；没有内网 http 线路的机器不在表里。 */
let proxyPorts = {};

async function refreshProxyState() {
  try {
    const st = await invoke('embed_proxy_state');
    proxyPorts = st?.ports && typeof st.ports === 'object' && !Array.isArray(st.ports) ? st.ports : {};
  } catch {
    proxyPorts = {}; // 老版本 App 没有这个命令：退回直连 iframe
  }
}

/** invoke 在远程页上到底通不通：Tauri 2 的 ACL 不认这个来源时，IPC 会一直失败。 */
async function ipcAlive() {
  try {
    await Promise.race([
      invoke('app_version'),
      new Promise((_, reject) => setTimeout(() => reject(new Error('ipc timeout')), 2500)),
    ]);
    return true;
  } catch {
    return false;
  }
}
/** @type {Map<string, {frame: HTMLIFrameElement, usedAt: number, server: any, src: string}>} */
const embeds = new Map();
let embedActive = null;

function embedServer(id) {
  return servers.find((x) => embedKey(x) === id) || null;
}

function syncEmbedToggle() {
  const btn = $('#embedToggle');
  if (!btn) return;
  btn.hidden = !isMobileShell;
  btn.textContent = `嵌入模式：${embedOn ? '开' : '关'}`;
}

/** 按当前在线状态把该有的 iframe 建出来，多的回收。 */
function ensureEmbedPool() {
  const stage = $('#stage');
  if (!stage) return;
  // 只收拿到反代端口的机器：公网 https 线路没法字节级转发，硬塞进 iframe
  // 只会回到「跨站 cookie 带不上、停在登录页」。没内网线路的机器在卡片上标注。
  const targets = proxyEmbedTargets(servers, proxyPorts);
  const wanted = [];
  for (const t of targets) {
    if (!statusMap?.[t.id]?.lanOk) continue;
    wanted.push({ id: t.id, usedAt: embeds.get(t.id)?.usedAt ?? Date.now() });
  }
  const entries = [...embeds.entries()].map(([id, v]) => ({ id, usedAt: v.usedAt }));
  const plan = planEmbeds(entries, embedActive, EMBED_CAPACITY, wanted);

  for (const id of plan.destroy) {
    const hit = embeds.get(id);
    if (!hit) continue;
    hit.frame.remove();
    embeds.delete(id);
    if (embedActive === id) embedActive = null;
  }

  for (const id of plan.create) {
    const server = embedServer(id);
    const target = targets.find((t) => t.id === id);
    if (!server || !target) continue;
    const frame = document.createElement('iframe');
    // 走本机反代：面板与 iframe 同为 127.0.0.1，cookie 才带得进去。
    // PIN 仍拼在第一次请求上，由反代转发给上游换 cookie。
    frame.src = embedSrc(target.src, target.pin);
    frame.className = 'hidden';
    frame.setAttribute('title', server.name || id);
    // 剪贴板与全屏要显式放行，否则会话页里「复制代码」会被静默拒绝
    frame.setAttribute('allow', 'clipboard-write; fullscreen');
    stage.append(frame);
    embeds.set(id, { frame, usedAt: Date.now(), server, src: frame.src });
  }
}

function activateEmbed(id) {
  const hit = embeds.get(id);
  if (!hit) return false;
  embedActive = id;
  for (const [key, v] of embeds) v.frame.classList.toggle('hidden', key !== id);
  hit.usedAt = Date.now();
  const stage = $('#stage');
  const bar = $('#embedBar');
  if (stage) stage.hidden = false;
  if (bar) bar.hidden = false;
  const title = $('#embedTitle');
  if (title) title.textContent = hit.server?.name || 'DSH Pocket';
  // 列表页收起来：它现在被 stage 盖住了，留着只会占返回栈
  const page = $('.page');
  if (page) page.hidden = true;
  return true;
}

function leaveEmbed() {
  embedActive = null;
  const stage = $('#stage');
  const bar = $('#embedBar');
  if (stage) stage.hidden = true;
  if (bar) bar.hidden = true;
  const page = $('.page');
  if (page) page.hidden = false;
  for (const v of embeds.values()) v.frame.classList.add('hidden');
}

/** 嵌入模式下的「打开这台电脑」：建/复用 iframe，不碰 Rust 的 navigate。 */
function openEmbed(server) {
  const id = embedKey(server);
  ensureEmbedPool();
  if (!embeds.has(id)) {
    setNote(
      proxyPorts?.[id]
        ? '这台电脑现在连不上内网，先检查手机和电脑是不是同一个 Wi-Fi。'
        : '这台电脑没有可用的内网线路，嵌入不可用（公网线路无法经反代转发）。',
    );
    return false;
  }
  return activateEmbed(id);
}

/** 抽屉点会话：嵌入模式下往目标 iframe 发消息，让页面自己切。 */
function openSessionInEmbed(machineId, sessionId) {
  const hit = embeds.get(machineId);
  if (!hit) return false;
  try {
    const origin = new URL(hit.src).origin;
    hit.frame.contentWindow?.postMessage({ type: 'pocket-open-session', sessionId }, origin);
    return true;
  } catch {
    return false;
  }
}

// iframe 里页面的请求：切机器 / 自己切了会话（用于同步浮层标题）
window.addEventListener('message', (e) => {
  if (!embedActive) return;
  const hit = embeds.get(embedActive);
  const origin = hit ? new URL(hit.src).origin : '';
  if (!hit || e.origin !== origin) return; // 父页只信当前这台机器的来源
  const msg = parseEmbedMessage({ origin: e.origin, payload: e.data }, allowedOriginsOf(hit.server));
  if (!msg) return;
  if (msg.type === 'switch-machine') {
    ensureEmbedPool();
    activateEmbed(msg.machineId);
  }
});

/** 把二维码内容解析成一条电脑记录。支持两种：
 *  1) dshpocket://add?v=1&name=…&lan=…&lpin=…&wan=…&wpin=…
 *  2) 旧码：http(s)://…/?token=…（单地址，按 URL 主机判定内网/公网） */
export function parseQr(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  if (text.startsWith('dshpocket://')) {
    const q = new URLSearchParams(text.slice(text.indexOf('?') + 1));
    const name = q.get('name') || '我的电脑';
    const lanUrl = q.get('lan') || '';
    const wanUrl = q.get('wan') || '';
    if (!lanUrl && !wanUrl) return null;
    return {
      id: '', name,
      lanUrl, lanPin: q.get('lpin') || '',
      wanUrl, wanPin: q.get('wpin') || '',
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
    };
  } catch { return null; }
}

let servers = [];
let statusMap = {};   // id → LineStatus（含 lanNote / wanNote）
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

/** 对 Rust 判不通的线路安排一次 WebView 复核（有去重、不阻塞界面）。 */
function kickFallback() {
  for (const s of servers) void runFallback(s.id, statusMap[s.id], s);
}

async function refresh() {
  await refreshProxyState();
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
  const text = ms == null ? label : `${label} ${ms} ms`;
  return el('span', { class: `pill ${tone}`, text });
}

function headPill(s, st) {
  const c = conn[s.id];
  if (c && !c.error) return el('span', { class: `pill busy`, text: c.done ? '已连接' : '连接中' });
  if (probing[s.id]) return el('span', { class: 'pill busy', text: '探测中' });
  if (!st) return el('span', { class: 'pill', text: '未探测' });
  if (st.lanOk) return linePill('内网', st.lanMs, 'lan');
  if (st.wanOk) return linePill('公网', st.wanMs, 'wan');
  return el('span', { class: 'pill off', text: '离线' });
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
  const key = `${id}:${st.channel}:${st.lanNote}:${st.wanNote}`;
  const fresh = (fallbackProbes[id]?.at ?? 0) + FALLBACK_TTL_MS > Date.now();
  if (fresh && fallbackProbes[id]?.sig === key) return;
  if (fallbackPending.has(key)) return;
  fallbackPending.add(key);
  try {
    const results = await Promise.all(jobs.map(async ([kind, url]) =>
      [kind, await webviewProbe(`${url.replace(/\/$/, '')}/?pocket-check=1`)]));
    const entry = { sig: key, at: Date.now() };
    for (const [kind, r] of results) if (r.ok) entry[kind] = r;
    fallbackProbes[id] = entry;
    render();
  } finally {
    fallbackPending.delete(key);
  }
}

/** 一行线路：探测中 / x ms / 不通 · 原因。原因必须写出来，否则用户不知道去查什么。 */
function lineRow(label, url, ms, ok, note, busy) {
  if (!url) return null;
  // 地址和延迟分两列：公网地址很长（https://d0438e6bf4e.dsh-pocket.chonghuo.vip:8443），
  // 拼成一行时会被省略号截断在「…」处，把后面的「198 ms」整个吃掉——
  // 看起来像公网没探测到结果。现在只让地址省略，延迟列固定可见。
  // 文本与增量更新共用 lineCells，避免合并时再次写飘。
  const c = lineCells({ url, ms, ok, note }, busy);
  return el('div', { class: 'line' },
    el('dt', { text: label }),
    el('dd', { class: 'line-url', title: c.urlTitle, text: c.urlText }),
    el('dd', { class: c.tailClass, title: c.tailTitle, text: c.tailText }),
  );
}

/** 卡片里那条「现在在做什么」：连接过程的每一步都写在这里，而不是让按钮沉默。 */
function stepLine(s) {
  const c = conn[s.id];
  if (!c) return null;
  if (c.error) {
    return el('div', { class: 'card-err' },
      `连不上：${c.error}`,
      el('div', { class: 'card-hint' }, hintFor(s)),
    );
  }
  return el('div', { class: 'step' }, el('span', { text: c.text || '正在连接…' }));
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
  if (lanCapable() === false) return '手机没连 Wi-Fi，所以内网连不上；连上电脑所在的 Wi-Fi，或用公网地址。';
  if (!s.wanUrl) return '手机和电脑要在同一个 Wi-Fi；出门用要先在插件里开公网隧道。';
  return '内网要在同一个 Wi-Fi；公网隧道可能没开，或地址已变。';
}

// 增量渲染用的节点缓存：id → 该卡片的 DOM 引用。
// 改前每次 render() 都 list.replaceChildren() 全量重建：后台每 10 秒广播一次状态，
// 就意味着一天 8000+ 次整表 reflow（还会打断正在进行的点击/焦点）。
const cardCache = new Map();

/** 建一张卡片，返回后续增量更新要用的引用。只在首次出现或结构（地址/名字）变化时调用。 */
function buildCard(s) {
  const cache = { server: s, sig: cardSig(s) };
  const h3 = el('h3', { text: s.name, title: s.name });
  const pillSlot = el('span', {});
  const lines = el('dl', { class: 'lines' });
  // 固定的占位容器：连接步骤那一行的内容整体替换，容器本身不动
  const stepSlot = el('div', {});
  // 所有回调都读 cache.server 而不是闭包里的 s：只改了密码（地址没变）时
  // 卡片不会重建，若绑的是旧的 s 就会拿错密码去连。
  const openBtn = el('button', { class: 'btn primary', text: '打开', onclick: () => connect(cache.server) });
  const probeBtn = el('button', {
    class: 'btn text',
    text: '重新探测',
    onclick: () => void probeOne(cache.server.id),
  });
  const delBtn = el('button', {
    class: 'btn text',
    text: '删除',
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
      el('button', { class: 'btn text', text: '编辑', onclick: () => openEditor(cache.server) }),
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
  return `${s.name}\u0000${s.lanUrl ?? ''}\u0000${s.wanUrl ?? ''}`;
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
  // 嵌入模式开着、但这台机器没有内网 http 线路（或反代没起来）：
  // 列表上直接标注，别等用户点进去才发现只能停在登录页。
  if (embedOn && isMobileShell && s.lanUrl && !proxyPorts?.[s.id]) {
    cache.pillSlot.append(el('span', { class: 'pill off', text: '嵌入不可用' }));
  }

  // 线路行：两条地址固定，文本按状态更新
  const wanted = [];
  if (s.lanUrl) wanted.push({ label: '内网', url: s.lanUrl, ms: st?.lanMs, ok: st?.lanOk, note: st?.lanNote });
  if (s.wanUrl) wanted.push({ label: '公网', url: s.wanUrl, ms: st?.wanMs, ok: st?.wanOk, note: st?.wanNote });
  if (cache.lines.children.length !== wanted.length) {
    cache.lines.replaceChildren(...wanted.map((r) =>
      lineRow(r.label, r.url, r.ms, r.ok, r.note, busy)));
  } else {
    wanted.forEach((r, i) => {
      const c = lineCells(r, busy);
      const row = cache.lines.children[i];
      const urlDd = row.children[1];
      const tailDd = row.children[2];
      if (urlDd.textContent !== c.urlText) urlDd.textContent = c.urlText;
      if (urlDd.title !== c.urlTitle) urlDd.title = c.urlTitle;
      if (tailDd.textContent !== c.tailText) tailDd.textContent = c.tailText;
      if (tailDd.title !== c.tailTitle) tailDd.title = c.tailTitle;
      if (tailDd.className !== c.tailClass) tailDd.className = c.tailClass;
    });
  }

  // 「连接中 / 连不上」那一行：内容整体替换，容器不动。
  // 容器本身是 .card 的 flex 子项、会吃掉 12px 的 gap，没内容时必须 hidden，
  // 否则卡片在空闲状态下比改前多出一条空白。
  const stepEl = stepLine(s);
  cache.stepSlot.replaceChildren(...(stepEl ? [stepEl] : []));
  cache.stepSlot.hidden = !stepEl;

  const openText = connecting ? '连接中…' : '打开';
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

/** 连接：先在本卡内逐行报进度（探测内网 → 退公网 → 打开），
 *  点了就有反应，其它卡片也不受影响。 */
async function connect(s) {
  // 嵌入模式：不 navigate，建/显示 iframe（切机器不重载）。
  // 嵌入不可用时**不要**回落到直连公网：跨站 iframe 必然停在登录页，
  // 那比明确说一句「嵌不进去」更让人困惑。
  if (embedOn && isMobileShell && openEmbed(s)) return;
  if (embedOn && isMobileShell) return;
  const prev = conn[s.id];
  if (prev && !prev.error && !prev.done) return;   // 已经在连，别叠第二次
  conn[s.id] = { text: '正在连接…' };
  setNote('');
  render();
  try {
    const url = await invoke('connect', { id: s.id, channel: null });
    conn[s.id] = { text: '已打开，正在跳转…', done: true };
    render();
    // Rust 侧已经 navigate 过一次；Android WebView 上它可能不生效，
    // 所以 500ms 后还停在地址簿（页面没被换掉）就自己跳一次。
    setTimeout(() => { if (url && !document.hidden) window.location.href = url; }, 500);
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

/** 时间：抽屉里只显示「几天前 / 几小时前」，精确到分钟没意义还占宽度。 */
function agoText(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const diff = Math.max(0, Date.now() - ms);
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  const day = Math.floor(hour / 24);
  if (day < 30) return `${day} 天前`;
  return new Date(ms).toLocaleDateString();
}

/** 画抽屉：机器 → 工作区 → 会话。空 / 离线都要说清楚原因，别只留一片空白。 */
function renderDrawer() {
  const body = $('#drawerBody');
  if (!body) return;
  body.replaceChildren();

  const servers = Array.isArray(sessionsData.servers) ? sessionsData.servers : [];
  if (servers.length === 0) {
    body.append(el('p', { class: 'drawer-empty', text: '还没有添加电脑' }));
    return;
  }

  let rendered = 0;
  for (const server of servers) {
    // 机器行：机器图标 + 名字 + 右侧「内网 27 ms」/「离线」。版式对齐 DSH 侧栏。
    const ms = typeof server.ms === 'number' ? server.ms : null;
    const meta = server.online
      ? [server.channel === 'wan' ? '公网' : '内网', ms === null ? '' : `${ms} ms`].filter(Boolean).join(' ')
      : (server.error ? '离线' : '离线');
    const head = el('div', { class: `drawer-machine${server.online ? ' online' : ''}`, title: server.error || '' },
      el('span', { class: 'dm-ico' }),
      el('span', { class: 'dm-name', text: server.name || server.id }),
      el('span', { class: 'dm-meta', text: meta }),
    );
    body.append(head);

    const workspaces = Array.isArray(server.workspaces) ? server.workspaces : [];
    if (!server.online || workspaces.length === 0) {
      if (server.online) body.append(el('p', { class: 'drawer-empty', text: '这台电脑还没有会话' }));
      continue;
    }

    for (const ws of workspaces) {
      const sessions = Array.isArray(ws.sessions) ? ws.sessions : [];
      if (sessions.length === 0) continue;
      // 三级：电脑 → 工作区 → 会话。工作区把会话包进 .drawer-sess，右侧竖线把层级钉住
      body.append(el('div', { class: 'drawer-ws' },
        el('span', { class: 'dz-folder' }),
        el('span', { class: 'ws-name', text: ws.title || ws.path || '工作区' }),
        el('span', { class: 'cnt', text: String(sessions.length) }),
      ));
      const list = el('div', { class: 'drawer-sess' });
      body.append(list);
      for (const sess of sessions) {
        const title = sess.displayTitle || sess.title || sess.id;
        const when = agoText(sess.updatedAt);
        list.append(el('button', {
          class: `drawer-session${sess.running ? ' running' : ''}`,
          type: 'button',
          title,
          onclick: () => pickSession(server, sess),
        },
          el('span', { class: 'dot' }),
          el('span', { class: 'title', text: title }),
          when ? el('span', { class: 'when', text: when }) : null,
        ));
        rendered += 1;
      }
    }
    if (workspaces.length > 0 && server.online) {
      // 有工作区但一条会话都没画出来（全是空会话/已归档）时给一句解释
      const before = body.children.length;
      if (before === 0) body.append(el('p', { class: 'drawer-empty', text: '还没有可显示的会话' }));
    }
  }

  if (rendered === 0 && !body.querySelector('.drawer-empty')) {
    body.append(el('p', { class: 'drawer-empty', text: '还没有可显示的会话（已归档的不在这里）' }));
  }
}

function openDrawer() {
  const drawer = $('#drawer');
  const mask = $('#drawerMask');
  if (!drawer) return;
  drawer.hidden = false;
  mask.hidden = false;
  const trigger = $('#footDrawer');
  if (trigger) trigger.setAttribute('aria-expanded', 'true');
  // 下一帧再加 .open：hidden 上的 transition 不会触发，直接开会「跳」出来
  requestAnimationFrame(() => drawer.classList.add('open'));
  renderDrawer();
  // 打开才拉一次：抽屉没人看时不打扰任何机器
  invoke('sessions_refresh').then((payload) => {
    sessionsData = payload || sessionsData;
    renderDrawer();
  }).catch(() => { /* 拉不到就显示上一份缓存 */ });
}

function closeDrawer() {
  const drawer = $('#drawer');
  const mask = $('#drawerMask');
  if (!drawer) return;
  drawer.classList.remove('open');
  mask.hidden = true;
  const trigger = $('#footDrawer');
  if (trigger) trigger.setAttribute('aria-expanded', 'false');
  // 等过渡结束再 hidden，否则会「唰」地消失
  setTimeout(() => { drawer.hidden = true; }, 180);
}

/** 点一条会话：先切到那台电脑，再让它的页面切到那个会话。 */
async function pickSession(server, sess) {
  closeDrawer();
  rememberLast({ serverId: server.id, sessionId: sess.id });
  const target = servers.find((s) => s.id === server.id) ?? { id: server.id, name: server.name };
  try {
    // 嵌入模式：页面已经在内存里（或刚建好），直接发消息让它切会话，不重载
    if (embedOn && isMobileShell && openEmbed(target)) {
      const id = embedKey(target);
      // iframe 可能刚创建还没挂上监听：等它加载完再发，最多等 8 秒
      const sent = openSessionInEmbed(id, sess.id);
      if (!sent) {
        const hit = embeds.get(id);
        if (hit) {
          hit.frame.addEventListener('load', () => openSessionInEmbed(id, sess.id), { once: true });
        }
      }
      return;
    }
    await connect(target);
    await invoke('open_session', { id: server.id, sessionId: sess.id });
  } catch (err) {
    setNote(`打开会话失败：${err?.message ?? err}`, true);
  }
}

// ---------- 首页 / 设置 与「上次的会话」 ----------
// 首页是 App 的落点：没有上次的会话就一块空态，有就自动接着上次那台机器那个会话。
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

/** 只看首页/设置两块视图，不动嵌入舞台与抽屉。 */
function showView(name) {
  const home = $('#home');
  const settings = $('#settings');
  const isSettings = name === 'settings';
  if (home) home.hidden = isSettings;
  if (settings) settings.hidden = !isSettings;
}

/** 续上次的会话：找到那台机器就直接连过去并切到会话，找不到就回首页。 */
async function resumeLast() {
  const last = readLast();
  if (!last?.sessionId) return false;
  const server = servers.find((s) => s.id === last.serverId);
  if (!server) return false;
  try {
    await connect(server);
    await invoke('open_session', { id: server.id, sessionId: last.sessionId });
    return true;
  } catch (err) {
    setNote(`继续上次的会话失败：${err?.message ?? err}`, true);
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
      if (!servers.length) { setNote('先添加一台电脑再分屏', true); return; }
      splitLabels = await invoke('split_all');
      if (splitLabels.length < servers.length) {
        setNote(`已横排 ${splitLabels.length} 台（上限 6 台，且要有地址）`, true);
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
  btn.textContent = on ? `退出分屏（${splitLabels.length}）` : '一键分屏';
  btn.classList.toggle('primary', on);
  btn.title = on
    ? '回到单屏，只留当前这一台'
    : `把地址簿里的电脑横排铺开（最多 6 台）`;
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
  const active = labels.length > 1 && edges.length === labels.length - 1;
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
  syncSplitBtn();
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
    try { applySplitLayout(await invoke('split_resize', job)); } catch { /* 老版本没有这个命令 */ }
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
  const saved = servers.find((x) => x.lanUrl === server.lanUrl && x.wanUrl === server.wanUrl);
  if (saved) void probeOne(saved.id);
}

async function removeServer(s) {
  // 同理不用 confirm()：第一次点改成「再点一次删除」，3 秒后还原。
  const btn = document.querySelector(`[data-del="${s.id}"]`);
  if (!btn || btn.dataset.armed !== '1') {
    if (btn) {
      btn.dataset.armed = '1';
      btn.textContent = '再点一次删除';
      setTimeout(() => { if (btn.dataset.armed === '1') { btn.dataset.armed = ''; btn.textContent = '删除'; } }, 3000);
    }
    return;
  }
  servers = await invoke('delete_server', { id: s.id });
  render();
}

function openEditor(seed) {
  editing = seed ?? { id: '', name: '', lanUrl: '', lanPin: '', wanUrl: '', wanPin: '' };
  const f = $('#form');
  for (const k of ['name', 'lanUrl', 'lanPin', 'wanUrl', 'wanPin']) f.elements[k].value = editing[k] ?? '';
  $('#editorTitle').textContent = editing.id ? '编辑电脑' : '添加电脑';
  $('#editor').showModal();
}

$('#form').addEventListener('submit', async (e) => {
  if (e.submitter?.value === 'cancel') return;
  const f = $('#form');
  const data = {
    id: editing?.id || '',
    name: f.elements.name.value.trim() || '我的电脑',
    lanUrl: f.elements.lanUrl.value.trim(),
    lanPin: f.elements.lanPin.value.trim(),
    wanUrl: f.elements.wanUrl.value.trim(),
    wanPin: f.elements.wanPin.value.trim(),
  };
  if (!data.lanUrl && !data.wanUrl) { e.preventDefault(); alert('内网和公网至少填一个'); return; }
  await saveAndProbe(data);
});

/** 分屏只对桌面端（macOS / Windows / Linux 窗口）有意义：手机端整机只有一个 WebView，
 *  同一时刻只能显示一页，没有「并排」这回事。平台以 Rust 侧的编译目标为准——
 *  横屏模式会把 UA 换成桌面 UA，靠 navigator.userAgent 会把 Android 误判成 Windows。 */
async function syncSplitVisibility() {
  const btn = $('#splitBtn');
  if (!btn) return;
  let platform = '';
  try { platform = await invoke('app_platform'); } catch { /* 浏览器预览时没有 IPC */ }
  const desktop = platform === 'macos' || platform === 'windows' || platform === 'linux';
  btn.hidden = !desktop;
  if (!desktop) return;
  // 分屏状态以 Rust 侧为准：从远端页面点「设置」回到列表页时，
  // 前端是重新加载的，本地变量不知道还在不在分屏里。
  try {
    splitLabels = await invoke('split_state');
  } catch { /* 老版本没有这个命令 */ }
  syncSplitBtn();
  await syncSplitLayout();
}

$('#scanBtn').addEventListener('click', () => startScan());
$('#splitBtn').addEventListener('click', () => void toggleSplit());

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
    if (!parsed) { hint.textContent = '这段内容不是 DSH Pocket 的配置，检查一下'; return; }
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
    hint.textContent = `打不开相机（${err.message || err}），把二维码内容粘到下面就行。`;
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
    hint.textContent = `扫码组件没加载出来（${err.message || err}），把二维码内容粘到下面就行。`;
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
        hint.textContent = '这不是 DSH Pocket 的二维码，换一个试试';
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
  $('#verLine').textContent = `版本 ${v}`;
  $('#updBtn').onclick = (ev) => { ev.preventDefault(); void checkUpdate(true); };

  // 远程页有底栏按钮，本页（电脑列表 / 设置）没有——横屏被强制后，从这页
  // 也得能切回竖屏，否则用户会被困在横屏。原生桥只在 Android 注入，其余端隐藏。
  const bridge = window.PocketOrientation;
  const ob = $('#orientBtn');
  if (bridge && ob) {
    const sync = () => {
      let on = false;
      try { on = !!bridge.isLandscape(); } catch { /* noop */ }
      ob.textContent = on ? '切回竖屏' : '横屏模式';
      ob.title = on ? '切回竖屏并恢复手机版页面' : '切到横屏并使用电脑版页面';
    };
    ob.hidden = false;
    sync();
    ob.onclick = () => { try { bridge.toggle(); setTimeout(sync, 400); } catch { /* noop */ } };
  }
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
    ? `${info.notes}（当前 ${info.current}）`
    : `当前版本 ${info.current}，下载安装后即可用新版本。`;
  if (!dlg.open) dlg.showModal();
  return true;
}
setUpdHandler((info) => {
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

/** 把面板搬到 127.0.0.1：嵌入模式开着、反代可用、这次没被关掉时才跳。
 *  整页重载无法避免，所以放在首屏渲染之后——用户先看到列表，不会盯着白屏。 */
async function enterLoopbackPanel() {
  if (ON_LOOPBACK_PANEL || !isMobileShell || !embedOn) return;
  let off = false;
  try { off = localStorage.getItem(PANEL_OFF_KEY) === 'off'; } catch { /* 读不到就按开着处理 */ }
  if (off) {
    try { await invoke('set_loopback_panel', { enabled: false }); } catch { /* 老版本没有这个命令 */ }
    return;
  }
  let st = null;
  try { st = await invoke('embed_proxy_state'); } catch { return; }
  const panelUrl = String(st?.panelUrl ?? '');
  if (!st?.enabled || !panelUrl || location.href.startsWith(panelUrl)) return;
  location.replace(panelUrl);
}

// 面板页（127.0.0.1）能不能调 Tauri 命令，全看远程 IPC 的 ACL 认不认这个来源。
// 认不了时这一页的 invoke 全会失败：记下开关、回本地页，别把用户扔在一个空壳上。
if (ON_LOOPBACK_PANEL && !(await ipcAlive())) {
  try { localStorage.setItem(PANEL_OFF_KEY, 'off'); } catch { /* 存不了只是下次再试一遍 */ }
  const back = String(window.__POCKET_PANEL_FALLBACK__ || '');
  if (back) location.replace(back);
  await new Promise(() => {}); // 跳转期间不继续初始化：这一页的命令都不可用
}

// 首屏只跑一轮：syncLanCapable 里已经会 refresh，改成「等它跑完再决定要不要补一次」。
// 改前这里是 set_lan_capable → refresh → 末尾又一个 refresh，首屏白跑 3 次
// 全量 render + 6 次 IPC。
await showVersion();
try {
  await invoke('set_lan_capable', { capable: lanCapable() !== false });
} catch {
  /* 非 Tauri 环境下忽略 */
}
await refresh();
syncEmbedToggle();
// 分屏按钮只给桌面端显示；同时把 Rust 侧的分屏状态捞回来（从远端页回列表时本地状态已丢）
void syncSplitVisibility();
  // 有上次的会话就直接接上；没有就停在首页空态（并把「继续上次」收起来）。
  const last = readLast();
  const resumeBtn = $('#homeResume');
  if (resumeBtn) resumeBtn.hidden = !(last && last.sessionId);
  if (last && last.sessionId) void resumeLast();
// 首屏画完再决定要不要搬面板（已经在了就什么都不做）
void enterLoopbackPanel();

// Rust 侧后台轮询会推线路状态
if (window.__TAURI__?.event) {
  window.__TAURI__.event.listen('pocket://status', (e) => {
    statusMap = e.payload ?? {};
    render();
    kickFallback();
    if (embedOn && isMobileShell) ensureEmbedPool();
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
  // 抽屉数据：Rust 每 10 秒聚合一次各机器的插件快照，内容变了才推；抽屉开着就重画
  window.__TAURI__.event.listen('pocket://sessions', (e) => {
    sessionsData = e.payload ?? sessionsData;
    if ($('#drawer') && !$('#drawer').hidden) renderDrawer();
  });
}

// 嵌入模式的浮层出口
$('#embedDrawer')?.addEventListener('click', openDrawer);
$('#embedList')?.addEventListener('click', leaveEmbed);
$('#embedToggle')?.addEventListener('click', () => {
  embedOn = !embedOn;
  try { localStorage.setItem(EMBED_KEY, embedOn ? '1' : '0'); } catch { /* 存不了就只在本次会话生效 */ }
  syncEmbedToggle();
  if (!embedOn) leaveEmbed();
  if (embedOn) void enterLoopbackPanel();
  setNote(embedOn ? '嵌入模式已开：连上后切机器不再重载' : '嵌入模式已关：回到原生页面');
});

// 抽屉入口：按钮开、遮罩/关闭/Esc 收
/** 页脚左边的抽屉入口：同一个按钮负责开与关（用户要的是「点击展开收起」）。 */
function toggleDrawer() {
  const drawer = $('#drawer');
  if (!drawer) return;
  if (!drawer.hidden) closeDrawer();
  else openDrawer();
}

$('#homeBrowse')?.addEventListener('click', () => showView('settings'));
$('#homeResume')?.addEventListener('click', () => { void resumeLast(); });
$('#drawerSettings')?.addEventListener('click', () => { closeDrawer(); showView('settings'); });
$('#footDrawer')?.addEventListener('click', toggleDrawer);
$('#drawerClose')?.addEventListener('click', closeDrawer);
$('#drawerMask')?.addEventListener('click', closeDrawer);
$('#drawerRefresh')?.addEventListener('click', () => {
  invoke('sessions_refresh').then((payload) => {
    sessionsData = payload || sessionsData;
    renderDrawer();
  }).catch(() => {});
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('#drawer') && !$('#drawer').hidden) closeDrawer();
});

// 前后台感知：窗口不可见时告诉 Rust 停掉后台探测，回到前台立刻恢复。
// 改前看门狗没有任何可见性判断，App 切到后台/锁屏后仍每 10 秒发一轮 HTTP。
const syncPollingPaused = () => {
  invoke('set_polling_paused', { paused: document.hidden }).catch(() => {});
};
document.addEventListener('visibilitychange', syncPollingPaused);
syncPollingPaused();

// 首屏已经画出来了，把窗口亮出来（窗口以 visible:false 启动，避免白闪）
invoke('show_main').catch(() => {});

// 自动检查更新：改前传的是 10 分钟，配合 visibilitychange 实测能到 200+ 次/天。
// 现在交给 update.js 的默认 6 小时（前台恢复时最多再补一次，见 startAutoCheck）。
void startAutoCheck();
