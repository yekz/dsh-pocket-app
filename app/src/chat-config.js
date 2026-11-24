// 视图模式的可测纯逻辑：模式持久化。浏览器里不传 storage 时用 localStorage。

/** 视图模式存在 localStorage 的哪个键：'native' 本地聊天 / 'web' 远程整页。 */
export const VIEW_MODE_KEY = 'pocket.viewMode';

function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** 读模式：只认 native / web，其它（含存储抛错）一律回落 web。 */
export function readViewMode(storage = defaultStorage()) {
  try {
    const v = storage?.getItem(VIEW_MODE_KEY);
    return v === 'native' ? 'native' : 'web';
  } catch {
    return 'web';
  }
}

/** 写模式：只接受 native / web，非法值归一为 web。返回实际写入值。 */
export function writeViewMode(mode, storage = defaultStorage()) {
  const value = mode === 'native' ? 'native' : 'web';
  try { storage?.setItem(VIEW_MODE_KEY, value); } catch { /* 隐私模式写不进去就算了 */ }
  return value;
}
