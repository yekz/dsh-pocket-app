// 布局模式判定（issue #74：宽屏手机/Pad 可选电脑布局）
//
// 优先级：URL 参数 (?dsh-layout=desktop|mobile|auto) > localStorage > 默认 auto。
//   - 'auto' 清掉 localStorage，仅按 matchMedia 走；
//   - 显式 'desktop' / 'mobile' 同步到 localStorage，下次无 URL 参数也走同样布局；
//   - 无 URL 参数（'' / null）只读不写，普通刷新必须保留用户已存的选择。
//
// 纯函数，便于单测；mobile-apply.tsx 读 DOM/localStorage 喂进来。

import { LAYOUT_STORAGE_KEY } from '../api.js';

/** @typedef {'mobile' | 'desktop'} ForcedLayout */

/** 解析输入。 */
export function resolveLayout({ urlValue, stored, narrowMatch }) {
  const url = String(urlValue ?? '').trim();
  if (url === 'desktop') return 'desktop';
  if (url === 'mobile') return 'mobile';
  // 'auto' / 空 / 非法值 → 用 localStorage / matchMedia
  if (stored === 'desktop' || stored === 'mobile') return stored;
  return narrowMatch ? 'mobile' : 'desktop';
}

/** 同步 localStorage 的副作用（在 mobileApply 入口跑一次）。返回最终存储值。 */
export function persistLayoutFromUrl(urlValue) {
  if (typeof localStorage === 'undefined') return '';
  const v = String(urlValue ?? '').trim();
  try {
    if (v === 'desktop' || v === 'mobile') localStorage.setItem(LAYOUT_STORAGE_KEY, v);
    else if (v === 'auto') localStorage.removeItem(LAYOUT_STORAGE_KEY);
    // 无 URL 参数 / 非法值：只读取，不删用户已存的选择（M-16）。
  } catch { /* 隐私模式/无 storage → 静默 */ }
  try {
    const s = localStorage.getItem(LAYOUT_STORAGE_KEY);
    return s === 'desktop' || s === 'mobile' ? s : '';
  } catch {
    return '';
  }
}

/** 读 localStorage 当前的 layout 值（'desktop' | 'mobile' | ''）。 */
export function readStoredLayout() {
  if (typeof localStorage === 'undefined') return '';
  try {
    const v = localStorage.getItem(LAYOUT_STORAGE_KEY);
    return v === 'desktop' || v === 'mobile' ? v : '';
  } catch {
    return '';
  }
}
