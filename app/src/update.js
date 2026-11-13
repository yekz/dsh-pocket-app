// 版本更新：从「明天見」服务器取 update.json，比版本号，提示下载安装。
// 校验放在 Rust 侧做（WebView 的 origin 是 tauri://localhost，直接 fetch 会被 CORS 拦）。

const invoke = window.__TAURI__?.core?.invoke ?? (() => Promise.reject(new Error('不在 Tauri 里运行')));

/** 更新清单地址；构建时可用 VITE_UPDATE_URL 覆盖，运行时可用 localStorage 覆盖（调试用）。 */
const DEFAULT_MANIFEST = import.meta.env.VITE_UPDATE_URL || '';

let currentVersion = '';
let lastNotice = 0;

/** 更新包里挑哪一端的产物：Android 装 APK，桌面端只给下载链接（自己覆盖安装）。
 *  不能只看 navigator.userAgent：横屏模式会把整个 WebView 的 UA 换成桌面 UA，
 *  那时 UA 会把 Android 误判成 Windows，于是去清单里找 windows 包。改为问 Rust 的
 *  编译目标（app_platform）；拿不到（浏览器里直接开发）才退回 UA。 */
let platformCache = '';
function uaPlatformKey() {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'macos';
  if (/Windows/i.test(ua)) return 'windows';
  return '';
}
async function platformKey() {
  if (!platformCache) {
    try { platformCache = await invoke('app_platform'); } catch { /* 不在 Tauri 里 */ }
    if (!platformCache) platformCache = uaPlatformKey();
  }
  return platformCache;
}
const isAndroid = async () => (await platformKey()) === 'android';

function cmp(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

/**
 * 安静提示：写在页脚「版本」旁边，几秒后自己消失。
 * 手动点「检查更新」而版本已是最新，这种事不需要占一条醒目的横幅——
 * 一条横幅会把电脑列表整体往下推，而它说的其实只是「没事」。
 */
function quietNote(text, tone = 'ok') {
  const box = document.querySelector('#footNote');
  if (!box) return;
  box.textContent = text;
  box.dataset.tone = tone;
  box.hidden = false;
  box.style.opacity = '1';
  clearTimeout(quietNote.timer);
  quietNote.timer = setTimeout(() => {
    box.style.opacity = '0';
    setTimeout(() => { box.hidden = true; }, 260);
  }, 3200);
}

function note(text, bad = false) {
  const box = document.querySelector('#note');
  if (!box) return;
  box.textContent = text;
  box.classList.toggle('bad', Boolean(bad));
  box.hidden = false;
  lastNotice = Date.now();
  if (!bad) setTimeout(() => { if (Date.now() - lastNotice > 3500) box.hidden = true; }, 4000);
}

/** 返回 { latest, url, notes, size } 或 null（没有更新 / 未配置）。 */
async function fetchManifest() {
  const url = localStorage.getItem('dsh-pocket.updateUrl') || DEFAULT_MANIFEST;
  if (!url) return null;
  const raw = await invoke('fetch_text', { url, timeoutMs: 8000 });
  const data = JSON.parse(raw);
  if (!data || !data.version) throw new Error('更新清单缺字段');
  const files = data.files && typeof data.files === 'object' ? data.files : {};
  // 顶层 url/size/sha256 是给「最早那版只有单文件清单」的 App 用的兼容字段，
  // 而那个单文件永远只有一个东西：Android 的 APK。
  // 所以它只能给 Android 兜底——否则桌面端会因为清单里没有 macos 包而
  // 退到顶层字段，拿 APK 的版本号去比，弹出「电脑端有安卓更新」这种荒唐提示。
  const pick = await platformKey();
  const legacy = pick === 'android' && data.url ? { url: data.url, size: data.size, sha256: data.sha256 } : null;
  const file = (pick && files[pick]) || legacy;
  return {
    latest: String(data.version),
    notes: String(data.notes || ''),
    publishedAt: String(data.publishedAt || ''),
    file: file ? { url: String(file.url), size: Number(file.size || 0), sha256: String(file.sha256 || '') } : null,
  };
}

export async function downloadAndInstall(info) {
  if (!info.file) {
    note(`有新版本 ${info.latest}，但清单里没有适用于这台设备的安装包。`, true);
    return;
  }
  note(`正在下载新版本 ${info.latest}…`);
  try {
    // 交给系统打开链接：Android 上是 ACTION_VIEW → 系统下载器拉 .apk 再拉起安装界面
    //（只需用户点一下「安装」）；桌面端则是浏览器下载 dmg/exe，用户自己覆盖安装。
    await invoke('open_external', { url: info.file.url });
    note(await isAndroid()
      ? `已交给系统下载 ${info.latest}，下载完成后点「安装」即可。`
      : `已打开 ${info.latest} 的下载链接，下载后覆盖安装即可。`);
  } catch (err) {
    note(`打不开下载地址：${err}`, true);
  }
}

/** 有更新时被调用；由 main.js 接上弹窗。返回 true 表示已处理（不再走 note 提示）。 */
let onUpdate = null;
export function setUpdHandler(fn) { onUpdate = fn; }

/** manual=true 时无论结果如何都给反馈；自动检查只在有更新时打扰用户。 */
export async function checkUpdate(manual = false) {
  if (!currentVersion) {
    try { currentVersion = await invoke('app_version'); } catch { currentVersion = ''; }
  }
  try {
    const info = await fetchManifest();
    if (!info) {
      if (manual) quietNote('还没配置更新服务器', 'bad');
      return;
    }
    if (cmp(info.latest, currentVersion) <= 0) {
      if (manual) quietNote('已是最新版本', 'ok');
      return;
    }
    // 清单里没有本平台的包，就不该提示「有更新」——那只是别的平台发了版。
    // 以前这里没设防，桌面端会拿安卓包的版本号弹「有可用更新 0.3.51」。
    if (!info.file) {
      if (manual) quietNote(`新版本 ${info.latest} 暂时没有这台设备的安装包`, 'ok');
      return;
    }
    // 自动检查命中更新：直接弹窗，比角落里一行字更难被错过。
    if (onUpdate && (await onUpdate({ ...info, current: currentVersion }))) return;
    note(`有新版本 ${info.latest}（当前 ${currentVersion}）${info.notes ? ` · ${info.notes}` : ''}`);
    const box = document.querySelector('#note');
    if (box) {
      const btn = document.createElement('button');
      btn.className = 'btn primary';
      btn.style.marginLeft = '10px';
      btn.textContent = (await isAndroid()) ? '下载并安装' : '打开下载页';
      btn.onclick = () => void downloadAndInstall(info);
      box.append(btn);
    }
  } catch (err) {
    if (manual) quietNote(`检查更新失败：${err}`, 'bad');
  }
}

export { currentVersion };

/** 定时轮询：启动时先查一次，之后每 intervalMs 查一次；同一版本只弹一次窗。 */
export async function startAutoCheck({ intervalMs = 10 * 60 * 1000 } = {}) {
  const run = () => { void checkUpdate(false); };
  run();
  const timer = setInterval(run, Math.max(60 * 1000, intervalMs));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) run(); });
  return () => clearInterval(timer);
}
