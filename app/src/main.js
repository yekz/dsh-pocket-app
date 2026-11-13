// DSH Pocket App 前端：地址簿（内网 + 公网双地址）、扫码添加、连接与线路状态。
// 连接逻辑在 Rust 侧（probe / connect / 后台轮询回切），这里只负责 UI 与扫码。
import jsQR from 'jsqr';
import { checkUpdate, downloadAndInstall, setUpdHandler, startAutoCheck } from './update.js';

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
let probing = {};     // id → true：正在探测（不该显示「未探测」，要显示「探测中」）
let conn = {};        // id → { text, done?, error? }：这台电脑正在做什么
let editing = null;

async function refresh() {
  servers = await invoke('list_servers');
  statusMap = await invoke('status_all');
  render();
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

/** 一行线路：探测中 / x ms / 不通 · 原因。原因必须写出来，否则用户不知道去查什么。 */
function lineRow(label, url, ms, ok, note, busy) {
  if (!url) return null;
  // 地址和延迟分两列：公网地址很长（https://d0438e6bf4e.dsh-pocket.chonghuo.vip:8443），
  // 拼成一行时会被省略号截断在「…」处，把后面的「198 ms」整个吃掉——
  // 看起来像公网没探测到结果。现在只让地址省略，延迟列固定可见。
  const tail = busy ? '探测中…' : ok ? `${ms} ms` : '不通';
  const detail = [url, note].filter(Boolean).join(' · ');
  return el('div', { class: 'line' },
    el('dt', { text: label }),
    el('dd', { class: 'line-url', title: detail, text: url }),
    el('dd', {
      class: ok || busy ? 'line-tail' : 'line-tail bad',
      title: note || '',
      text: tail,
    }),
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
function syncLanCapable() {
  const capable = lanCapable() !== false;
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

function render() {
  const list = $('#list');
  list.replaceChildren();
  $('#empty').hidden = servers.length > 0;
  for (const s of servers) {
    const st = statusMap[s.id];
    const busy = probing[s.id];
    const c = conn[s.id];
    const connecting = Boolean(c && !c.error && !c.done);
    list.append(el('article', { class: `card${connecting ? ' is-busy' : ''}` },
      el('div', { class: 'card-head' },
        el('h3', { text: s.name, title: s.name }),
        headPill(s, st),
      ),
      el('dl', { class: 'lines' },
        lineRow('内网', s.lanUrl, st?.lanMs, st?.lanOk, st?.lanNote, busy && Boolean(s.lanUrl)),
        lineRow('公网', s.wanUrl, st?.wanMs, st?.wanOk, st?.wanNote, busy && Boolean(s.wanUrl)),
      ),
      stepLine(s),
      el('div', { class: 'actions' },
        el('button', {
          class: 'btn primary',
          text: connecting ? '连接中…' : '打开',
          disabled: connecting,
          onclick: () => connect(s),
        }),
        el('span', { class: 'spacer' }),
        el('button', {
          class: 'btn text',
          text: '重新探测',
          disabled: busy,
          onclick: () => void probeOne(s.id),
        }),
        el('button', { class: 'btn text', text: '编辑', onclick: () => openEditor(s) }),
        el('button', { class: 'btn text', text: '删除', 'data-del': s.id, onclick: () => removeServer(s) }),
      ),
    ));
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

$('#scanBtn').addEventListener('click', () => startScan());

// 断网、切 Wi-Fi、开热点都会改变「能不能连内网」，跟着重新判定
addEventListener('online', syncLanCapable);
addEventListener('offline', syncLanCapable);
if (navigator.connection?.addEventListener) {
  navigator.connection.addEventListener('change', syncLanCapable);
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
  // 这两个按钮必须在申请相机之前绑好：相机打不开时（没有权限、没摄像头、
  // 桌面端窗口不该拿相机）用户仍然要用「用这段配置」和「取消」。
  const stop = () => {
    stream?.getTracks().forEach((t) => t.stop());
    $('#scanner').close();
  };
  $('#scanCancel').onclick = stop;
  $('#pasteOk').onclick = async () => {
    const parsed = parseQr($('#pasteQr').value);
    if (!parsed) { hint.textContent = '这段内容不是 DSH Pocket 的配置，检查一下'; return; }
    stop();
    await saveAndProbe(parsed);
  };

  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
  } catch (err) {
    hint.textContent = `打不开相机（${err.message || err}），把二维码内容粘到下面就行。`;
    return;
  }
  video.srcObject = stream;
  await video.play();
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  const tick = async () => {
    if (!stream || !$('#scanner').open) return;
    if (video.readyState === video.HAVE_ENOUGH_DATA) {
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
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
    requestAnimationFrame(() => { void tick(); });
  };
  requestAnimationFrame(() => { void tick(); });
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

await showVersion();
await invoke('set_lan_capable', { capable: lanCapable() !== false }).catch(() => {});
await refresh();

// Rust 侧后台轮询会推线路状态
if (window.__TAURI__?.event) {
  window.__TAURI__.event.listen('pocket://status', (e) => {
    statusMap = e.payload ?? {};
    render();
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
}

await refresh();
void startAutoCheck({ intervalMs: 10 * 60 * 1000 });
