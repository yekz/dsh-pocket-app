// 桌面端语言偏好：首次启动按系统语言匹配，之后记住用户选择。
// 事实源是生成的目录 app/src/i18n/generated.js；本模块只管持久化与 DOM 重绘。
import { t, setLang, currentLang, fromSystemLang, LANG_LABELS } from './generated.js';

const STORAGE_KEY = 'pocket.language';

/** Rust get_language 命令尚未提供；接上后在这里优先读它，localStorage 继续兜底。 */
async function readRustLanguage() {
  const invoke = window.__TAURI__?.core?.invoke;
  if (!invoke) return null;
  try {
    const raw = await invoke('get_language');
    return raw && LANG_LABELS[raw] ? raw : null;
  } catch {
    return null; // 命令尚未在 Rust 侧实现时，回退本地偏好。
  }
}

/** 启动时定语言：Rust 偏好 > 本地偏好 > 系统语言 > zh。 */
export async function initLanguage() {
  let lang = await readRustLanguage();
  if (!lang) {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved && LANG_LABELS[saved]) lang = saved;
    } catch { /* 隐私模式读不到，走系统语言 */ }
  }
  if (!lang) {
    try { lang = fromSystemLang(navigator.language); } catch { /* 没有 navigator 时用 zh */ }
  }
  setLang(lang || 'zh');
  applyLanguageLabels();
  applyStaticI18n();
}

/** 把 [data-i18n] 节点按其标记的通道重绘。key 就是中文源串。 */
export function applyStaticI18n() {
  for (const node of document.querySelectorAll('[data-i18n]')) {
    const key = node.getAttribute('data-i18n');
    if (!key) continue;
    if (node.hasAttribute('data-i18n-text')) node.textContent = t(key);
    if (node.hasAttribute('data-i18n-placeholder')) node.placeholder = t(key);
    if (node.hasAttribute('data-i18n-title')) node.title = t(key);
    if (node.hasAttribute('data-i18n-aria')) node.setAttribute('aria-label', t(key));
  }
}

function applyLanguageLabels() {
  const value = document.querySelector('#languageValue');
  if (value) value.textContent = LANG_LABELS[currentLang()] || '简体中文';
}

/** 切语言：改事实源、持久化、重绘静态节点，再让调用方重绘动态文案。 */
export function applyLanguage(lang, redraw) {
  const next = lang && LANG_LABELS[lang] ? lang : 'zh';
  setLang(next);
  try { localStorage.setItem(STORAGE_KEY, next); } catch { /* 隐私模式忽略 */ }
  applyLanguageLabels();
  applyStaticI18n();
  if (typeof redraw === 'function') redraw();
}