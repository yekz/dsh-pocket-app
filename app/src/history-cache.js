// 历史缓存种子：点开会话时先用上次的历史同步渲染，后台刷新覆盖。
// 纯函数 + 可注入 storage/clock，node:test 直接测。
//
// 两级存储：热路径读模块级 Map（避免 Android WebView 上 localStorage 同步 IPC
// 卡一下，见 main.js:522-528 的教训）；冷启动从 localStorage seed 一次，写盘
// debounce。key 用 threadIdOf（serverId::sessionId），不同电脑的同名会话不串。

export const CACHE_KEY = 'pocket.historyCache.v1';
export const MAX_ENTRIES = 30;
export const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function defaultStorage() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

/**
 * @param {{storage?:object, now?:()=>number, debounceMs?:number}} opts
 */
export function createHistoryCache({ storage = defaultStorage(), now = () => Date.now(), debounceMs = 150 } = {}) {
  const map = new Map();
  let timer = null;

  // 冷启动 seed：一次读盘，剔除过期条目。坏 JSON 当空。
  try {
    const raw = storage?.getItem?.(CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const t = now();
      if (parsed && typeof parsed === 'object') {
        for (const [key, entry] of Object.entries(parsed)) {
          if (!entry || typeof entry !== 'object') continue;
          if (Number.isFinite(entry.savedAt) && t - entry.savedAt > MAX_AGE_MS) continue;
          map.set(key, entry);
        }
      }
    }
  } catch { /* 坏 JSON / 存储不可用：空缓存起步 */ }

  const evictOldest = () => {
    while (map.size > MAX_ENTRIES) {
      let oldestKey = null;
      let oldestAt = Infinity;
      for (const [key, entry] of map) {
        const at = Number.isFinite(entry?.savedAt) ? entry.savedAt : 0;
        if (at < oldestAt) { oldestAt = at; oldestKey = key; }
      }
      if (oldestKey == null) break;
      map.delete(oldestKey);
    }
  };

  const write = () => {
    timer = null;
    try {
      const out = {};
      for (const [key, entry] of map) out[key] = entry;
      storage?.setItem?.(CACHE_KEY, JSON.stringify(out));
    } catch { /* 写不进去就算了，缓存只是提速 */ }
  };

  const flush = () => {
    if (timer != null && typeof clearTimeout === 'function') clearTimeout(timer);
    write();
  };

  const schedule = () => {
    if (typeof setTimeout !== 'function') return;
    if (timer != null) clearTimeout(timer);
    timer = setTimeout(write, debounceMs);
  };

  return {
    storage,
    get(key) {
      const entry = map.get(key);
      if (!entry) return null;
      // 读命中不刷新 savedAt，也不碰 localStorage——热路径只走内存。
      return entry;
    },
    set(key, entry) {
      if (!key || !entry) return;
      map.set(key, { ...entry, savedAt: now() });
      evictOldest();
      schedule();
    },
    delete(key) {
      map.delete(key);
      schedule();
    },
    flush,
  };
}
