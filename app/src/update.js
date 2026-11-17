// 版本更新：从「明天見」服务器取 update.json，比版本号，提示下载安装。
// 校验放在 Rust 侧做（WebView 的 origin 是 tauri://localhost，直接 fetch 会被 CORS 拦）。

const invoke = window.__TAURI__?.core?.invoke ?? (() => Promise.reject(new Error('不在 Tauri 里运行')));

/** 更新清单地址；构建时可用 VITE_UPDATE_URL 覆盖，运行时可用 localStorage 覆盖（调试用）。 */
const DEFAULT_MANIFEST = import.meta.env.VITE_UPDATE_URL || '';

let currentVersion = '';
let lastNotice = 0;
/** 上一次检查更新的时间戳（ms）：visibilitychange 补查靠它做节流。 */
let lastCheckAt = 0;
/** 已经提示过的版本号：同一版本不再重复挂按钮。 */
let lastSeenVersion = '';
/** 当前挂在 #note 里的那颗「下载」按钮：重新挂之前先摘掉旧的那颗。 */
let updateBtn = null;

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

/**
 * manual=true 时无论结果如何都给反馈；自动检查只在有更新时打扰用户。
 * 返回 'latest' | 'no-package' | 'no-server' | 'update' | 'error'：
 * 点抽屉底部版本号的人就在原地等结论，光写一条可能看不见的提示等于没反应。
 */
export async function checkUpdate(manual = false) {
  if (!currentVersion) {
    try { currentVersion = await invoke('app_version'); } catch { currentVersion = ''; }
  }
  lastCheckAt = Date.now();
  try {
    const info = await fetchManifest();
    if (!info) {
      if (manual) quietNote('还没配置更新服务器', 'bad');
      return 'no-server';
    }
    if (cmp(info.latest, currentVersion) <= 0) {
      // 已是最新：收掉可能挂着的旧「下载」按钮（本分支防重复逻辑），
      // 页脚安静提示即可，不占一条横幅（上游 51ee2d8）。
      lastSeenVersion = '';
      if (updateBtn) { updateBtn.remove(); updateBtn = null; }
      if (manual) quietNote('已是最新版本', 'ok');
      return 'latest';
    }
    // 清单里没有本平台的包，就不该提示「有更新」——那只是别的平台发了版（上游 ebd5b32）。
    // 同样收掉旧按钮，避免上一次留下的下载按钮继续挂着。
    if (!info.file) {
      lastSeenVersion = '';
      if (updateBtn) { updateBtn.remove(); updateBtn = null; }
      if (manual) quietNote(`新版本 ${info.latest} 暂时没有这台设备的安装包`, 'ok');
      return 'no-package';
    }
    // 自动检查命中更新：直接弹窗，比角落里一行字更难被错过。
    if (onUpdate && (await onUpdate({ ...info, current: currentVersion }))) return 'update';
    note(`有新版本 ${info.latest}（当前 ${currentVersion}）${info.notes ? ` · ${info.notes}` : ''}`);
    // 同一版本只挂一颗按钮：改前每 10 分钟 append 一次，一天能堆几十上百颗。
    // 上游已把 !info.file 提前 return，这里不用再判一次。
    if (lastSeenVersion === info.latest && updateBtn?.isConnected) return 'update';
    lastSeenVersion = info.latest;
    if (updateBtn?.isConnected) updateBtn.remove();
    updateBtn = null;
    const box = document.querySelector('#note');
    if (box) {
      const btn = document.createElement('button');
      btn.className = 'btn primary';
      btn.style.marginLeft = '10px';
      // 与远程页、原生对话框同一个词：三处弹窗说的是同一件事，叫法别分叉。
      btn.textContent = (await isAndroid()) ? '立即更新' : '打开下载页';
      btn.onclick = () => void downloadAndInstall(info);
      box.append(btn);
      updateBtn = btn;
    }
  } catch (err) {
    if (manual) quietNote(`检查更新失败：${err}`, 'bad');
    return 'error';
  }
  return 'update';
}

export { currentVersion };

/**
 * 定时轮询：启动时先查一次，之后每 intervalMs 查一次。
 *
 * 间隔是「刚发版多久之后打开 App 能被告知」的下限：拉到几小时，发完版那阵子
 * 打开 App 一律说「已是最新」。清单只有几百字节，15 分钟一次代价可以忽略；
 * 每次窗口重新可见不再无脑再查，只在距上次超过 10 分钟时补一次，
 * 那样来回切窗口也不会刷请求。
 */
export async function startAutoCheck({ intervalMs = 15 * 60 * 1000 } = {}) {
  const run = () => { void checkUpdate(false); };
  run();
  const gap = Math.max(60 * 1000, intervalMs);
  const timer = setInterval(run, gap);
  document.addEventListener('visibilitychange', () => {
    // 回到前台只在真的隔了很久才补查，避免来回切窗口就刷一次
    if (!document.hidden && Date.now() - lastCheckAt >= Math.min(gap, 10 * 60 * 1000)) run();
  });
  return () => clearInterval(timer);
}
