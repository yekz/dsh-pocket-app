// DSH Pocket App 前端：地址簿（内网 + 公网双地址）、扫码添加、连接与线路状态。
// 连接逻辑在 Rust 侧（probe / connect / 后台轮询回切），这里只负责 UI 与扫码。
import jsQR from 'jsqr';

const invoke = window.__TAURI__?.core?.invoke ?? (() => Promise.reject(new Error('不在 Tauri 里运行')));

const $ = (sel) => document.querySelector(sel);
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2).toLowerCase(), v);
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
let statusMap = {};   // id → {channel, reachable}
let editing = null;

async function refresh() {
  servers = await invoke('list_servers');
  statusMap = await invoke('status_all');
  render();
}

/** 一台电脑的线路小结：内网通了就报内网延迟，否则报公网，都不通报离线。 */
function channelTag(id) {
  const st = statusMap[id];
  if (!st) return el('span', { class: 'tag', text: '未探测' });
  if (st.lanOk) return el('span', { class: 'tag lan', text: '内网优先' });
  if (st.wanOk) return el('span', { class: 'tag wan', text: '走公网' });
  return el('span', { class: 'tag off', text: '离线' });
}

function render() {
  const list = $('#list');
  list.replaceChildren();
  $('#empty').hidden = servers.length > 0;
  for (const s of servers) {
    const st = statusMap[s.id] ?? {};
    const card = el('div', { class: 'card' },
      el('h3', {}, el('span', { text: s.name }), channelTag(s.id)),
      s.lanUrl ? el('div', { class: 'url', text: `内网 ${s.lanUrl}` }) : null,
      s.wanUrl ? el('div', { class: 'url', text: `公网 ${s.wanUrl}` }) : null,
      el('div', { class: 'url', text: (() => {
        const st = statusMap[s.id];
        if (!st) return '还没探测';
        const parts = [];
        parts.push(st.lanOk ? `内网 ${st.lanMs} ms` : (s.lanUrl ? '内网不通' : ''));
        parts.push(st.wanOk ? `公网 ${st.wanMs} ms` : (s.wanUrl ? '公网不通' : ''));
        return `线路：${parts.filter(Boolean).join(' · ') || '两条都不通'}`;
      })() }),
      el('div', { class: 'actions' },
        el('button', { class: 'primary', text: st.channel === 'offline' || !st.channel ? '打开' : '打开', onclick: () => connect(s) }),
        el('button', { class: 'ghost', text: '编辑', onclick: () => openEditor(s) }),
        el('button', { class: 'ghost', text: '删除', 'data-del': s.id, onclick: () => removeServer(s) }),
      ),
    );
    list.append(card);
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

async function connect(s) {
  setNote(`正在连接「${s.name}」…`);
  try {
    const url = await invoke('connect', { id: s.id, channel: null });
    // Rust 侧已经 navigate 过一次；Android WebView 上它可能不生效，
    // 所以 900ms 后还停在地址簿（页面没被换掉）就自己跳一次。
    setNote(`正在打开 ${url}`);
    setTimeout(() => { if (url && !document.hidden) window.location.href = url; }, 900);
  } catch (err) {
    setNote(`连不上：${err}`, true);
  }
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
  servers = await invoke('save_server', { server: data });
  render();
});

$('#scanBtn').addEventListener('click', () => startScan());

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
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
  } catch (err) {
    hint.textContent = `打不开相机（${err.message || err}），请用手动填写。`;
    return;
  }
  video.srcObject = stream;
  await video.play();
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  const stop = () => {
    stream?.getTracks().forEach((t) => t.stop());
    $('#scanner').close();
  };
  $('#scanCancel').onclick = stop;
  $('#pasteOk').onclick = async () => {
    const parsed = parseQr($('#pasteQr').value);
    if (!parsed) { hint.textContent = '这段内容不是 DSH Pocket 的配置，检查一下'; return; }
    stop();
    servers = await invoke('save_server', { server: parsed });
    render();
  };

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
          servers = await invoke('save_server', { server: parsed });
          render();
          return;
        }
        hint.textContent = '这不是 DSH Pocket 的二维码，换一个试试';
      }
    }
    requestAnimationFrame(() => { void tick(); });
  };
  requestAnimationFrame(() => { void tick(); });
}

// Rust 侧后台轮询会推线路状态
if (window.__TAURI__?.event) {
  window.__TAURI__.event.listen('pocket://status', (e) => {
    statusMap = e.payload ?? {};
    render();
  });
}

await refresh();
