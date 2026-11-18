import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createHistoryCache,
  CACHE_KEY,
  MAX_ENTRIES,
  MAX_AGE_MS,
} from '../app/src/history-cache.js';

// 历史缓存种子：点开会话时先用上次的历史同步渲染，后台再刷新覆盖。
// 纯函数 + 可注入 storage/clock，node:test 直接测，不碰真实 localStorage。

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _map: map,
  };
}

const msg = (id) => ({ id, role: 'user', content: id });

test('写入后能读回，key 是线程 id（区分机器）', () => {
  const cache = createHistoryCache({ storage: fakeStorage(), now: () => 1000 });
  cache.set('emu1::session-a', { messages: [msg('1')], oldestSeq: 5, hasMore: true });
  const got = cache.get('emu1::session-a');
  assert.deepEqual(got.messages.map((m) => m.id), ['1']);
  assert.equal(got.oldestSeq, 5);
  assert.equal(got.hasMore, true);
  assert.equal(cache.get('emu2::session-a'), null, '不同机器的同名会话互不串');
});

test('get 命中内存 map，不每次读 localStorage（避免 Android 同步 IPC 卡顿）', () => {
  const storage = fakeStorage();
  const cache = createHistoryCache({ storage, now: () => 1000 });
  cache.set('k', { messages: [msg('1')] });
  let reads = 0;
  const orig = storage.getItem;
  storage.getItem = (k) => { reads += 1; return orig(k); };
  cache.get('k');
  assert.equal(reads, 0, '热路径只读内存，不碰 localStorage');
});

test('冷启动从 localStorage seed 一次', () => {
  const storage = fakeStorage();
  const saved = { 'emu1::s': { messages: [msg('seed')], oldestSeq: 3, hasMore: false, savedAt: 1000 } };
  storage.setItem(CACHE_KEY, JSON.stringify(saved));
  const cache = createHistoryCache({ storage, now: () => 1100 });
  assert.deepEqual(cache.get('emu1::s').messages.map((m) => m.id), ['seed']);
});

test('超过 7 天的条目启动时丢弃', () => {
  const storage = fakeStorage();
  const stale = { 'emu1::old': { messages: [msg('old')], savedAt: 1000 } };
  const fresh = { 'emu1::new': { messages: [msg('new')], savedAt: 1000 + MAX_AGE_MS } };
  storage.setItem(CACHE_KEY, JSON.stringify({ ...stale, ...fresh }));
  const now = 1000 + MAX_AGE_MS + 1;
  const cache = createHistoryCache({ storage, now: () => now });
  assert.equal(cache.get('emu1::old'), null, '超过 7 天的清掉');
  assert.ok(cache.get('emu1::new'), '刚好 1 天内的保留');
});

test('超过 30 条上限时丢弃最旧的', () => {
  const cache = createHistoryCache({ storage: fakeStorage(), now: () => 1000 });
  for (let i = 0; i < MAX_ENTRIES + 5; i += 1) {
    cache.set(`k${i}`, { messages: [msg(String(i))], savedAt: 1000 + i });
  }
  assert.equal(cache.get('k0'), null, '最旧的被淘汰');
  assert.ok(cache.get(`k${MAX_ENTRIES + 4}`), '最新的保留');
  cache.flush();
  const saved = JSON.parse(cache.storage.getItem(CACHE_KEY));
  assert.ok(Object.keys(saved).length <= MAX_ENTRIES, '落盘也不超上限');
});

test('坏 JSON 不抛错，当成空缓存', () => {
  const storage = fakeStorage();
  storage.setItem(CACHE_KEY, '{not json');
  const cache = createHistoryCache({ storage, now: () => 1000 });
  assert.equal(cache.get('any'), null);
});

test('set 写盘走 debounce，flush 立即落盘', () => {
  let saved = 0;
  const storage = fakeStorage();
  const orig = storage.setItem;
  storage.setItem = (k, v) => { if (k === CACHE_KEY) saved += 1; orig(k, v); };
  const cache = createHistoryCache({ storage, now: () => 1000, debounceMs: 10 });
  cache.set('k', { messages: [msg('1')] });
  assert.equal(saved, 0, 'set 不立即写盘');
  cache.flush();
  assert.equal(saved, 1, 'flush 立即落盘一次');
});

test('delete 删单条', () => {
  const cache = createHistoryCache({ storage: fakeStorage(), now: () => 1000 });
  cache.set('k', { messages: [msg('1')] });
  cache.delete('k');
  assert.equal(cache.get('k'), null);
});
