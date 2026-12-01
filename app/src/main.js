// DSH Pocket App 前端：地址簿（内网 + 公网双地址）、扫码添加、连接与线路状态。
// 连接逻辑在 Rust 侧（probe / connect / 后台轮询回切），这里只负责 UI 与扫码。
// jsQR 改成动态 import：它只在点「扫码」时用得上，静态引入会让每个用户
// 首屏都下载并解析约 120 KB（压缩后 ~40 KB）的解码器。见 startScan()。
import { checkUpdate, downloadAndInstall, setUpdHandler, startAutoCheck } from './update.js';
import { effectiveStatus, webviewProbe, FALLBACK_TTL_MS } from './probe-fallback.js';
import { lineCells } from './line-cells.js';
import { pixelToFraction, edgesToHandles, clampFraction } from './split-layout.js';
import { writeViewMode } from './chat-config.js';
import { createLandingCoordinator } from './landing-epoch.js';
import { createViewModeStore } from './view-mode-store.js';
// 模型品牌图标：构建期从 dsh-claude-style 的 Lobe mark 裁好、随 App 一起打包。
// 放 .json 而不是 .js 是为了让守卫测试直接 JSON.parse 校验（见 test/guards/brand-marks.test.js）。
import marks from './brand-marks.json';

const invoke = window.__TAURI__?.core?.invoke ?? (() => Promise.reject(new Error('不在 Tauri 里运行')));

const $ = (sel) => document.querySelector(sel);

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
setTimeout(hideBootCover, 8000);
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
    const name = q.get('name') || '我的电脑';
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
/** 当前打开的那条会话（`机器id:会话id`）：抽屉里给它一层底色，一眼看出自己在哪。 */
let activeSession = '';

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
  if (c && !c.error) return el('span', { class: `pill busy`, text: c.done ? '已连接' : '连接中' });
  if (probing[s.id]) return el('span', { class: 'pill busy', text: '探测中' });
  if (!st) return el('span', { class: 'pill', text: '未探测' });
  // 纯链路耗时（conn）与顶栏、抽屉、设置页同一个口径；旧插件不带 conn 时退回完整请求。
  if (st.lanOk) return linePill('内', st.lanConnMs ?? st.lanMs, 'lan');
  if (st.wanOk) return linePill('公', st.wanConnMs ?? st.wanMs, 'wan');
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

/**
 * 电脑是哪一家的：插件的快照里带 process.platform，只看图标形状不做品牌冒用。
 * 必须放在模块顶层：buildCard（设置页卡片）和 renderDrawer 都要用它，
 * 写进 renderDrawer 里会让启动时的 render() 抛 ReferenceError，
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
  if (s.lanUrl) wanted.push({ label: '内网', url: s.lanUrl, ms: st?.lanConnMs ?? st?.lanMs, ok: st?.lanOk, note: st?.lanNote });
  if (s.wanUrl) wanted.push({ label: '中转', url: s.wanUrl, ms: st?.wanConnMs ?? st?.wanMs, ok: st?.wanOk, note: st?.wanNote });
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

/** 连接兜底导航的代次：500ms 后只有最后一发意图能跳，防止连点两台被旧导航拽回。 */
let connectGen = 0;

/** 连接：先在本卡内逐行报进度（探测内网 → 退公网 → 打开），
 *  点了就有反应，其它卡片也不受影响。 */
async function connect(s) {
  const prev = conn[s.id];
  if (prev && !prev.error && !prev.done) return;   // 已经在连，别叠第二次
  conn[s.id] = { text: '正在连接…' };
  setNote('');
  render();
  try {
    // 横屏时把「电脑版」写进目标页 URL：跨机器导航不会走 MainActivity.applyMode()
    // 的 loadUrl(withLayout(...))，不带这个参数首帧会按窄视口回落成手机版。
    let landscape = false;
    try { landscape = !!window.PocketOrientation?.isLandscape?.(); } catch {}
    const url = await invoke('connect', { id: s.id, channel: null, desktopLayout: landscape });
    conn[s.id] = { text: '已打开，正在跳转…', done: true };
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

/** 画抽屉：机器 → 工作区 → 会话。空 / 离线都要说清楚原因，别只留一片空白。 */
/**
 * 抽屉里折叠起来的工作区（项目）：键是 `电脑id:工作区`。
 * 存 localStorage——「这台手机上我不想看的那几个项目」是跨启动的习惯，
 * 不是一个页面里的临时状态。
 */
const FOLDED_WS_KEY = 'pocket.drawer.foldedWs';
const foldedWs = (() => {
  try {
    const raw = localStorage.getItem(FOLDED_WS_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(list) ? list : []);
  } catch {
    return new Set();
  }
})();
function saveFoldedWs() {
  try {
    localStorage.setItem(FOLDED_WS_KEY, JSON.stringify([...foldedWs]));
  } catch {
    /* 隐私模式写不进去：这次折叠仍然有效，只是重启后忘掉 */
  }
}
// 折叠只切 DOM，持久化用定时器合并：Android WebView 的 localStorage 是主线程同步
// IPC，写在点击回调里会让「点一下」卡一下；连点几次只在最后一次落盘。
let saveFoldedWsTimer = 0;
function scheduleSaveFoldedWs() {
  clearTimeout(saveFoldedWsTimer);
  saveFoldedWsTimer = setTimeout(() => { saveFoldedWs(); }, 150);
}
// 抽屉画面的签名：只取会改变像素的三样，别把每轮都变的 sessionsData.at 算进来
// （PITFALLS §3 记过这个坑：整包 stringify 让「变了才画」恒真，每轮全量重画）。
function drawerSig() {
  return JSON.stringify([
    sessionsData.servers,
    activeSession,
    [...foldedWs].sort(),
  ]);
}
let drawerSigCache = '';
// 折叠是局部切换：改 Set、切按钮与会话容器的 class、对齐签名缓存，不整表重建。
function toggleWsFold(wsKey, head, list) {
  const folded = !foldedWs.has(wsKey);
  if (folded) foldedWs.add(wsKey);
  else foldedWs.delete(wsKey);
  head.classList.toggle('fold', folded);
  head.setAttribute('aria-expanded', folded ? 'false' : 'true');
  head.title = folded ? '展开这个项目' : '收起这个项目';
  list.classList.toggle('fold', folded);
  // DOM 已经切到新折叠态，把缓存对齐：下一次真有会话数据变化才重建。
  drawerSigCache = drawerSig();
  scheduleSaveFoldedWs();
}

function renderDrawer() {
  const body = $('#drawerBody');
  if (!body) return;
  const sig = drawerSig();
  if (sig === drawerSigCache && body.firstChild) return;
  drawerSigCache = sig;
  const frag = document.createDocumentFragment();

  const servers = Array.isArray(sessionsData.servers) ? sessionsData.servers : [];
  if (servers.length === 0) {
    frag.append(el('p', { class: 'drawer-empty', text: '还没有添加电脑' }));
    body.replaceChildren(frag);
    return;
  }

  /**
   * 会话用的模型：品牌图标 + 模型名。
   * 图标是随包的 SVG（brand-marks.json），认不出的品牌退回首字母色块——
   * 这一行必须画得出东西，否则行高会在有模型/没模型之间跳。
   */
  function modelLine(model) {
    if (!model || !model.model) return null;
    const mark = marks[model.brand];
    const badge = el('span', { class: 'mbadge', 'aria-hidden': 'true' });
    if (mark) {
      // SVG 走 innerHTML：这些字符串是构建期从 claude-style 裁出来的静态资源，
      // 不含用户输入，没有注入面。
      badge.innerHTML = `<svg viewBox="${mark.viewBox.join(' ')}" width="12" height="12">${mark.svg}</svg>`;
    } else {
      badge.textContent = model.mark || '?';
      if (model.color) badge.style.color = model.color;
    }
    return el('span', { class: 'model' }, badge, el('span', { class: 'mname', text: shortModel(model.model, model.brand) }));
  }

  /**
   * 16 格心跳条：旧左新右，只取最近 16 个采样。
   * 档位阈值只在 Rust 的 beat_sample 定；这里原样透传 sample.level，网页壳不重算。
   * 窗口不足 16 格时左边补空格（data-level="x"），条宽不随数据量跳动。
   */
  function beatStrip(server) {
    const st = statusMap[server.id];
    const beat = Array.isArray(st?.beat) ? st.beat : [];
    const samples = beat.slice(-BEAT_STRIP_CELLS);
    const strip = el('div', {
      class: 'dm-beat',
      'data-dsh-pocket-beat': '',
      role: 'button',
      tabIndex: 0,
      'aria-label': (server.name || '电脑') + ' 的心跳，点击查看诊断',
      onclick: () => openHeartbeat(server),
      onkeydown: (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openHeartbeat(server);
        }
      },
    });
    for (let i = 0; i < BEAT_STRIP_CELLS; i++) {
      const s = samples[i];
      strip.append(el('span', {
        class: 'dm-beat-cell',
        'data-level': s ? String(s.level) : 'x',
        title: s ? (s.ms == null ? '不通' : s.ms + ' ms') : '无数据',
      }));
    }
    return strip;
  }

  /** 点击心跳条开的诊断面板：展示该机每个采样的时间/通道/耗时/档位。 */
  function openHeartbeat(server) {
    const st = statusMap[server.id];
    const beat = Array.isArray(st?.beat) ? st.beat : [];
    if (!beatDlg) {
      beatDlg = el('dialog', { class: 'beat-dlg', 'data-dsh-pocket-beat-panel': '' });
      // 点遮罩关掉面板，与 #editor / #scanner 的原生 dialog 行为一致。
      beatDlg.addEventListener('click', (e) => {
        if (e.target === beatDlg) beatDlg.close();
      });
      document.body.append(beatDlg);
    }
    const list = el('div', { class: 'beat-list' });
    if (!beat.length) list.append(el('div', { class: 'beat-empty', text: '暂无心跳采样' }));
    for (const s of beat) {
      const ms = s.ms == null ? '不通' : s.ms + ' ms';
      const ch = s.ch === 'lan' ? '内网' : s.ch === 'wan' ? '公网' : '离线';
      const lv = s.level === 2 ? '快' : s.level === 1 ? '慢' : '断';
      list.append(el('div', { class: 'beat-row' },
        el('span', { class: 'beat-at', text: new Date(s.at).toLocaleTimeString() }),
        el('span', { class: 'beat-ch', text: ch }),
        el('span', { class: 'beat-ms', text: ms }),
        el('span', { class: 'beat-level', text: lv }),
      ));
    }
    const close = el('button', {
      class: 'beat-close', type: 'button', text: '关闭',
      onclick: () => beatDlg.close(),
    });
    beatDlg.replaceChildren(
      el('div', { class: 'beat-head', text: (server.name || '电脑') + ' · 心跳明细' }),
      list,
      close,
    );
    if (!beatDlg.open) beatDlg.showModal();
  }

  /** 机器行右侧：只画**当前正在走**那条线的名字与延迟。 */
  // 以前内网、公网各画一行带绿点，用户得自己在两条读数里猜「现在走哪条」；
  // 切网期间两行都还是上一张网的旧读数，看着像「明明通着却很慢」。
  // 现在一条线一行：名字用全称（内网/中转/Tailcat），切网中写「切换中」。
  function metaLines(server) {
    // 线路读数优先取线路状态（每次探测就推一次），会话快照只是兜底：
    // 会话快照 10 秒一轮，切网那几秒里它还是上一张网的旧数字。
    const st = statusMap[server.id];
    const line = st ? lineOf(st) : null;
    const switching = st ? st.switching === true : server.switching === true;
    const ms = line ? Number(line.ms) || 0 : Number(server.ms) || 0;
    const label = line ? line.label : (server.lineLabel || '');
    const known = !!label && ms > 0 && !switching;
    const cls = switching ? 'switching' : known ? (line ? line.tone : toneOfLabel(label)) : 'off';
    const text = switching ? '切换中' : known ? `${ms}ms` : '—';
    return el('span', { class: 'dm-meta' },
      el('span', { class: `dm-line ${cls}` },
        el('span', { class: 'k', text: label || '线路' }),
        el('span', { class: 'v', text }),
      ),
      beatStrip(server),
    );
  }

  /**
   * 线路名 → 三称呼与配色。只认这三个名字，别的（含旧的 wan）一律当没线路。
   *
   * 延时一律取 st.ms（当前线路的纯链路耗时）。按线路各读一套完整请求字段时，
   * 同一时刻顶栏、抽屉、诊断面板会显示三个不同的数（真机出现过 890 与 23）。
   */
  function lineOf(st) {
    const ch = st.channel;
    if (ch === 'lan') return { label: '内网', tone: 'lan', ms: st.ms };
    if (ch === 'relay' || ch === 'wan') return { label: '中转', tone: 'relay', ms: st.ms };
    if (ch === 'tailcat') return { label: 'Tailcat', tone: 'tailcat', ms: st.ms };
    return null;
  }
  function toneOfLabel(label) {
    if (label === '内网') return 'lan';
    if (label === '中转') return 'relay';
    if (label === 'Tailcat') return 'tailcat';
    return 'off';
  }

  let rendered = 0;
  for (const server of servers) {
    // 一台电脑一组：机器行之后紧跟它自己的工作区与会话，缩进在机器名下，
    // 这样两台的会话不会混成一张平铺的列表。
    // 离线时列表还在，但内容是上次读到的：标 stale 让 CSS 灰显，不与当前状态混淆。
    const stale = server.stale === true;
    const group = el('div', { class: `drawer-group${server.online ? ' online' : ''}${stale ? ' stale' : ''}` });
    frag.append(group);
    const machineHead = el('div', { class: 'drawer-machine', title: server.error || '' },
      ...(platformClass(server.platform) === 'unknown'
        ? []
        : [el('span', { class: `dm-ico ${platformClass(server.platform)}`, 'aria-hidden': 'true' })]),
      el('span', { class: 'dm-name', text: server.name || server.id }),
      metaLines(server),
    );
    group.append(machineHead);

    const workspaces = Array.isArray(server.workspaces) ? server.workspaces : [];
    const offline = !server.online;
    if (offline) {
      // 离线只写一条横幅，下面的项目与会话照旧画（缓存），不再整块 continue。
      group.append(el('p', {
        class: 'drawer-err',
        role: 'status',
        text: server.error || '连不上这台电脑',
      }));
    }
    if (workspaces.length === 0) {
      group.append(el('p', {
        class: 'drawer-empty',
        text: offline ? '上次也没有读到会话' : '这台电脑还没有会话',
      }));
      continue;
    }

    for (const ws of workspaces) {
      const sessions = Array.isArray(ws.sessions) ? ws.sessions : [];
      if (sessions.length === 0) continue;
      // 空会话（开过、没发过消息）只在它就是当前打开的那条时才画——宿主也是这么过滤的：
      // 点到别处之后它就该消失，否则同一个目录下会堆出一排同名的「新会话」。
      const visible = sessions.filter((sess) => !sess.blank || `${server.id}:${sess.id}` === activeSession);
      if (visible.length === 0) continue;
      // 三级：电脑 → 工作区 → 会话。工作区把会话包进 .drawer-sess，右侧竖线把层级钉住。
      // 工作区那一行可点：收起/展开自己下面那批会话（计数留在行上，别像是"会话没了"）。
      const wsKey = `${server.id}:${ws.id || ws.path || ws.title || ''}`;
      const folded = foldedWs.has(wsKey);
      // 折叠态只切 class，不整表重建：会话容器始终建好，收起时由 CSS 整块隐藏。
      const head = el('button', {
        class: `drawer-ws${folded ? ' fold' : ''}`,
        type: 'button',
        'aria-expanded': folded ? 'false' : 'true',
        title: folded ? '展开这个项目' : '收起这个项目',
        onclick: () => toggleWsFold(wsKey, head, list),
      },
        el('span', { class: 'ws-car', 'aria-hidden': 'true' }),
        el('span', { class: 'dz-folder' }),
        el('span', { class: 'ws-name', text: ws.title || ws.path || '工作区' }),
        el('span', { class: 'cnt', text: String(visible.length) }),
      );
      group.append(head);
      const list = el('div', { class: `drawer-sess${folded ? ' fold' : ''}` });
      group.append(list);
      for (const sess of visible) {
        // 空标题时不要画 session-<uuid>：那是内部标识，不是给用户看的名字。
        const rawTitle = sess.displayTitle || sess.title || '';
        const title = sess.untitled || !rawTitle || rawTitle === sess.id ? '新会话' : rawTitle;
        const key = `${server.id}:${sess.id}`;
        const model = modelLine(sess.model);
        list.append(el('button', {
          class: `drawer-session${sess.running ? ' running' : ''}${key === activeSession ? ' cur' : ''}`,
          type: 'button',
          title: sess.model ? `${title} · ${sess.model.model}` : title,
          onclick: () => pickSession(server, sess),
        },
          el('span', { class: 'sdot' }),
          el('span', { class: 'body' },
            el('span', { class: 'title', text: title }),
            model,
          ),
        ));
        rendered += 1;
      }
    }
    if (workspaces.length > 0 && !offline) {
      // 有工作区但一条会话都没画出来（全是空会话/已归档）时给一句解释。
      // 离线时横幅已经说明状态，不再叠一句空态。
      if (group.children.length === 1) group.append(el('p', { class: 'drawer-empty', text: '还没有可显示的会话' }));
    }
  }

  if (rendered === 0 && !frag.querySelector('.drawer-empty') && !frag.querySelector('.drawer-err')) {
    frag.append(el('p', { class: 'drawer-empty', text: '还没有可显示的会话（已归档的不在这里）' }));
  }
  // 离屏构建完一次性挂载：不再每建一个节点就触发一次 live DOM 重排。
  body.replaceChildren(frag);
}

function openDrawer() {
  // 先撤掉待执行的隐藏：180ms 内关→开时不撤销，rAF 加 .open 后会被旧定时器设 hidden。
  clearTimeout(drawerHideTimer);
  // 安卓上如果原生壳接管了抽屉，按钮要转给它；没接管（0.3.92 起默认交回页面）
  // 桥会返回 false，这时继续往下开页面自己那一份，否则就是「点了没反应」。
  if (window.PocketUI && window.PocketUI.openDrawer) {
    try {
      if (window.PocketUI.openDrawer() === true) return;
    } catch (e) { /* 桥坏了，退回本地抽屉 */ }
  }
  const drawer = $('#drawer');
  const mask = $('#drawerMask');
  if (!drawer) return;
  drawer.hidden = false;
  mask.hidden = false;
  // 原生左边缘接管条调它（与远程页同名，壳只认这个名字）。
  window.__pocketOpenDrawer = openDrawer;
  window.__pocketCloseDrawer = closeDrawer;
  // 推送式：正文（顶栏 / 视图 / 底栏）整体右移让出抽屉的位置，由 CSS 的
  // body.drawer-open 驱动；遮罩只是透明的「点外面关掉」命中区，不压暗。
  document.body.classList.add('drawer-open');
  // 抽屉一开就说明用户要自己选，别让启动时的自动续会话把他拽走
  cancelAutoResume();
  // Android 的系统返回由 MainActivity.kt 的 OnBackPressedCallback 接管：它得知道抽屉开着，
  // 才会把「返回」消费成「关抽屉」。iOS / 桌面没有这颗桥，缺桥时静默跳过。
  try { window.PocketUI && window.PocketUI.setDrawerOpen(true); } catch (e) { /* 没有原生桥 */ }
  const trigger = $('#footDrawer');
  if (trigger) trigger.setAttribute('aria-expanded', 'true');
  // 下一帧再加 .open：hidden 上的 transition 不会触发，直接开会「跳」出来
  requestAnimationFrame(() => drawer.classList.add('open'));
  renderDrawer();
  // 打开才拉一次：抽屉没人看时不打扰任何机器
  const gen = ++sessionsGen;
  invoke('sessions_refresh').then((payload) => {
    if (applySessions(payload, gen)) renderDrawer();
  }).catch(() => { /* 拉不到就显示上一份缓存 */ });
}

function closeDrawer() {
  const drawer = $('#drawer');
  const mask = $('#drawerMask');
  if (!drawer) return;
  drawer.classList.remove('open');
  document.body.classList.remove('drawer-open');
  try { window.PocketUI && window.PocketUI.setDrawerOpen(false); } catch (e) { /* 没有原生桥 */ }
  mask.hidden = true;
  const trigger = $('#footDrawer');
  if (trigger) trigger.setAttribute('aria-expanded', 'false');
  // 等过渡结束再 hidden，否则会「唰」地消失。
  // 存句柄：180ms 内又开抽屉时要取消，否则正文被推开却看不见抽屉（审计 F2）。
  clearTimeout(drawerHideTimer);
  drawerHideTimer = setTimeout(() => { drawer.hidden = true; }, 180);
}

// 原生返回键（MainActivity.kt）关抽屉时调这里：本地页是抽屉的拥有者，
// 状态必须走同一条 closeDrawer，才不会出现「原生以为关了、页面还开着」。
window.__pocketCloseDrawer = closeDrawer;

/** 点一条会话：先切到那台电脑，再让它的页面切到那个会话。
 *  原生模式下不导航远程整页，直接开本地聊天页。 */
async function pickSession(server, sess) {
  closeDrawer();
  rememberLast({ serverId: server.id, sessionId: sess.id });
  noteViewed(server.id, sess.id);
  activeSession = `${server.id}:${sess.id}`;

  if (viewModeStore.get() === 'native') {
    void openChatView(server.id, sess.id);
    return;
  }

  showView('session');
  const target = servers.find((s) => s.id === server.id) ?? { id: server.id, name: server.name };
  try {
    // 直接点名要哪条会话：Rust 那边导航到目标页后由 on_page_load 按 webview
    // label 取 pending_sessions 里的会话并点开。不能先 connect() 再 open_session——
    // connect() 有一发 500ms 的兜底跳转，会把那次导航盖成首页（屏幕上是「Welcome back」）。
    await invoke('open_session', { id: server.id, sessionId: sess.id });
  } catch (err) {
    try {
      await connect(target);
    } catch (err2) {
      setNote(`打开会话失败：${err2?.message ?? err2}`, true);
    }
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
  try { localStorage.setItem(VIEW_KEY, name); } catch (e) {}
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
  btn.textContent = native ? '网页' : '原生';
  btn.title = native ? '切回网页版会话' : '用本地原生页看会话（免下载远程整页）';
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
    else { showView('session'); setNote('先从工作区挑一台电脑，再点一条会话'); }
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
let autoResumeTimer = 0;
let autoResumeCancelled = false;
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
      // 分屏与全览互斥：先收起全览（Rust 侧 enter_split 也会兜底一次）。
      if (overviewLabels.length) {
        await invoke('overview_exit');
        overviewLabels = [];
      }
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
    syncOverviewBtn();
  }
}

/** 按钮文案跟着全览状态走。 */
function syncOverviewBtn() {
  const btn = $('#overviewBtn');
  if (!btn || btn.hidden) return;
  const on = overviewLabels.length > 0;
  btn.textContent = on ? `退出全览（${overviewLabels.length}）` : '会话全览';
  btn.classList.toggle('primary', on);
  btn.title = on ? '回到单屏，收起所有会话格子' : '把进行中的会话各铺一格';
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
      btn.textContent = '再点一次删除';
      setTimeout(() => { if (btn.dataset.armed === '1') { btn.dataset.armed = ''; btn.textContent = '删除'; } }, 3000);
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
    tailcatUrl: f.elements.tailcatUrl.value.trim(),
  };
  if (!data.lanUrl && !data.wanUrl && !data.tailcatUrl) { e.preventDefault(); alert('内网、中转、Tailcat 至少填一个'); return; }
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
      showVerNote('检查中…');
      let verdict = '最新';
      let tone = 'ok';
      try {
        // 手动点版本号就是「我现在就要结果」：先清掉「稍后提醒」的记忆，
        // 否则之前点过「稍后」会让这次检查只写一行字、不弹更新窗口，
        // 体感就是「点版本号不会跳更新了」。
        dismissed.clear();
        const r = await checkUpdate(true);
        if (r === 'latest') verdict = '已是最新';
        else if (r === 'no-package') verdict = '暂无安装包';
        else if (r === 'no-server') { verdict = '没配更新服务器'; tone = 'bad'; }
        else if (r === 'error') { verdict = '检查失败'; tone = 'bad'; }
        else verdict = '';
      } finally {
        foot.dataset.busy = '';
      }
      // 有更新时 checkUpdate 会自己弹更新窗口，这里不再补一句结论。
      if (verdict) showVerNote(verdict === '已是最新' ? '已是最新版本' : verdict, tone === 'bad');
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
    ? `${info.notes}（当前 ${info.current}）`
    : `当前版本 ${info.current}，下载安装后即可用新版本。`;
  if (!dlg.open) dlg.showModal();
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
    else { showView('session'); setNote('先从工作区挑一台电脑，再点一条会话'); }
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
  showBootCover('正在切换…');
  void (async () => {
    await refresh();
    const target = servers.find((s) => s.id === bootServer);
    if (!target) {
      showView('session');
      setNote('那台电脑已经不在地址簿里了', true);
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
        setNote(`打不开那条会话：${err}`, true);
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
    // 抽屉里那行线路读数也来自线路状态：只重画主列表的话，切网后抽屉
    // 会一直停在旧读数（抽屉重画以前只挂 pocket://sessions，最多等 30 秒）。
    if ($('#drawer') && !$('#drawer').hidden) {
      drawerSigCache = '';   // 线路状态不进 drawerSig，强制重建一次
      renderDrawer();
    }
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
    applySessions(e.payload, ++sessionsGen);
    if ($('#drawer') && !$('#drawer').hidden) renderDrawer();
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
$('#drawerClean')?.addEventListener('click', () => {
  const gen = ++sessionsGen;
  invoke('sessions_refresh').then((payload) => {
    if (applySessions(payload, gen)) renderDrawer();
  }).catch(() => {});
});
// 手动翻面日夜：写 html 属性覆盖，系统主题一变立刻撤掉，重新跟随系统。
// 本地页的页面本身不重载，只换 CSS 变量；远程 DSH 页不在这里碰。
const themeMQ = window.matchMedia?.('(prefers-color-scheme: dark)');
$('#drawerTheme')?.addEventListener('click', () => {
  const root = document.documentElement;
  // 没有覆盖时取系统当前值当起点，再翻面。否则在深色系统里第一次点会写成 dark，
  // 画面纹丝不动，用户以为按钮坏了。
  const current = root.dataset.themeOverride
    ? root.dataset.themeOverride === 'dark'
    : Boolean(themeMQ?.matches);
  root.dataset.themeOverride = current ? 'light' : 'dark';
  const svg = $('#drawerTheme svg');
  const dark = root.dataset.themeOverride === 'dark';
  svg?.querySelector('.theme-sun-core')?.setAttribute('style', dark ? 'display:none' : '');
  svg?.querySelector('.theme-sun-rays')?.setAttribute('style', dark ? 'display:none' : '');
  svg?.querySelector('.theme-moon')?.setAttribute('style', dark ? '' : 'display:none');
});
themeMQ?.addEventListener?.('change', () => {
  delete document.documentElement.dataset.themeOverride;
});
// Esc：先收抽屉，再收设置页（手机外接键盘 / 桌面端调试都能用）。
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if ($('#drawer') && !$('#drawer').hidden) { closeDrawer(); return; }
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
