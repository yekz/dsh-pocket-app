// 代理注入的浏览器 polyfill（RANDOM_UUID_POLYFILL）行为测试：
// 1. crypto.randomUUID（非安全上下文缺失时安装）
// 2. AbortSignal.any（issue #53：Android 厂商浏览器/WebView 无原生实现时安装）
// 3. let location 遮蔽 + Proxy 伪装 hostname（issue #58：局域网 settings isLoopback）
// 用 node:vm 模拟浏览器全局执行脚本字符串（self 指向 node 全局，删除原生 any 模拟缺失）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';

const { RANDOM_UUID_POLYFILL } = await import('../lib/proxy.mjs');

/** 提取 script 体（vm 只接受纯 JS）。 */
function polyfillJs() {
  return RANDOM_UUID_POLYFILL.match(/<script[^>]*>([\s\S]*)<\/script>/)?.[1] ?? RANDOM_UUID_POLYFILL;
}

test('polyfill：注入内容带判重标记，且包含 AbortSignal.any 与 randomUUID 两个补丁', () => {
  assert.ok(RANDOM_UUID_POLYFILL.includes('data-dsh-pocket-polyfill="1"'), '带注入判重标记');
  assert.ok(RANDOM_UUID_POLYFILL.includes('AbortSignal.any'), '含 AbortSignal.any polyfill');
  assert.ok(RANDOM_UUID_POLYFILL.includes('randomUUID'), '含 crypto.randomUUID polyfill');
});

/** 在模拟浏览器上下文里执行 polyfill 脚本（self = node 全局，能访问 AbortSignal 等）。
 *  RANDOM_UUID_POLYFILL 是完整 <script> 标签，vm 只接受纯 JS——先提取 script 体。 */
function runPolyfill() {
  const js = polyfillJs();
  const context = {
    self: globalThis, AbortController, AbortSignal, Uint8Array, Array, String, setTimeout, clearTimeout,
    window: { location: { hostname: '192.168.1.50', origin: 'http://192.168.1.50:3081', search: '', href: 'http://192.168.1.50:3081/', reload: () => 'reloaded', assign() {}, replace() {} } },
  };
  runInNewContext(js, context);
  return context;
}

test('polyfill：原生 AbortSignal.any 存在时不覆盖', () => {
  const orig = AbortSignal.any;
  try {
    runPolyfill(); // 原生存在（node 22 有）→ 脚本不安装
    assert.equal(AbortSignal.any, orig, '不覆盖原生实现');
  } finally {
    AbortSignal.any = orig;
  }
});

test('polyfill（issue #53）：缺失 AbortSignal.any 时安装且行为正确', () => {
  const orig = AbortSignal.any;
  try {
    delete AbortSignal.any; // 模拟 Android 厂商浏览器/WebView（无原生 any）
    runPolyfill();
    assert.equal(typeof AbortSignal.any, 'function', '缺失时安装 polyfill');

    // ① 任一输入 signal abort → 组合 signal 同步 abort
    const c1 = new AbortController();
    const c2 = new AbortController();
    const s1 = AbortSignal.any([c1.signal, c2.signal]);
    assert.equal(s1.aborted, false, '初始未中止');
    c1.abort('reason-x');
    assert.equal(s1.aborted, true, '任一 abort → 组合 abort');
    assert.equal(s1.reason, 'reason-x', '保留第一个 abort reason');

    // ② 输入 signal 已经 aborted → 立即返回 aborted signal
    const pre = new AbortController();
    pre.abort(new Error('pre-aborted'));
    const s2 = AbortSignal.any([pre.signal]);
    assert.equal(s2.aborted, true, '已 aborted 输入 → 立即 aborted');
    assert.equal(s2.reason.message, 'pre-aborted', '保留 reason');

    // ③ 第二个 signal 之后 abort → 同样生效（reason 保留第一个）
    const c3 = new AbortController();
    const c4 = new AbortController();
    const s3 = AbortSignal.any([c3.signal, c4.signal]);
    c4.abort('reason-y');
    assert.equal(s3.aborted, true, '任意位置的 signal abort 都生效');
    assert.equal(s3.reason, 'reason-y', 'reason 正确');
  } finally {
    AbortSignal.any = orig;
  }
});

test('polyfill：注入内容包含 AbortSignal.prototype.throwIfAborted 补丁', () => {
  assert.ok(
    RANDOM_UUID_POLYFILL.includes('throwIfAborted'),
    '旧 WebView（Chrome <112）没有 throwIfAborted，DSH 导航第一行就调它'
  );
});

test('polyfill（旧 WebView）：缺失 throwIfAborted 时安装，已中止抛 reason、未中绝不抛', () => {
  // DSH 的 workspaceNavigation.replaceMain() 第一行 signal.throwIfAborted()，
  // MuMu 的旧 Android WebView 没有这个 API → 点会话/点工作区都在第一行抛
  // TypeError: signal.throwIfAborted is not a function，页面停在 hero。
  const proto = AbortSignal.prototype;
  const orig = proto.throwIfAborted;
  try {
    delete proto.throwIfAborted;
    runPolyfill();
    assert.equal(typeof proto.throwIfAborted, 'function', '缺失时安装 throwIfAborted');

    const live = new AbortController();
    assert.doesNotThrow(() => live.signal.throwIfAborted(), '未中止不抛');

    const done = new AbortController();
    const reason = new Error('stop-now');
    done.abort(reason);
    assert.throws(() => done.signal.throwIfAborted(), e => e === reason, '已中止抛原样 reason');

    const plain = new AbortController();
    plain.abort();
    assert.throws(() => plain.signal.throwIfAborted(), '无 reason 时也会抛');
  } finally {
    if (orig === undefined) delete proto.throwIfAborted;
    else proto.throwIfAborted = orig;
  }
});

test('polyfill：randomUUID 在缺失时安装（非安全上下文场景）', () => {
  const { crypto } = globalThis;
  if (!crypto) return; // node 22 有 webcrypto；无则跳过
  const orig = crypto.randomUUID;
  try {
    delete crypto.randomUUID;
    runPolyfill();
    assert.equal(typeof crypto.randomUUID, 'function', '缺失时安装 randomUUID');
    const id = crypto.randomUUID();
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, 'v4 UUID 格式');
  } finally {
    crypto.randomUUID = orig;
  }
});


// ---- 旧 WebView 缺 ES2022–ES2024 API：真机日志实测的报错清单 ----
// 证据（0.3.164 真机 + MuMu 模拟器，logcat [WEB] 行）：
//   Uncaught TypeError: Promise.withResolvers is not a function @ http://127.0.0.1:47821/:344
//   Uncaught TypeError: e is not iterable（插件 combo 包）
//   unhandledrejection TypeError: rows.toSorted is not a function
// 这些 API 在旧 Android WebView（Chrome < 119）里都没有，DSH 页面一执行就崩。

test('polyfill：注入内容覆盖真机缺的 ES2022–ES2024 API', () => {
  for (const name of [
    'withResolvers',
    'toSorted',
    'toReversed',
    'toSpliced',
    'findLast',
    'findLastIndex',
    'groupBy',
    'structuredClone',
    'hasOwn',
    'isWellFormed',
    'toWellFormed',
  ]) {
    assert.ok(RANDOM_UUID_POLYFILL.includes(name), `polyfill 必须覆盖 ${name}（真机报错清单里的）`);
  }
});

test('polyfill（旧 WebView）：缺失 Promise.withResolvers 时安装且语义正确', async () => {
  const orig = Promise.withResolvers;
  try {
    delete Promise.withResolvers;
    runPolyfill();
    assert.equal(typeof Promise.withResolvers, 'function', '缺失时安装');
    const { promise, resolve, reject } = Promise.withResolvers();
    assert.ok(promise instanceof Promise, '返回 promise');
    assert.equal(typeof resolve, 'function');
    assert.equal(typeof reject, 'function');
    resolve('ok');
    assert.equal(await promise, 'ok');
  } finally {
    if (orig === undefined) delete Promise.withResolvers;
    else Promise.withResolvers = orig;
  }
});

test('polyfill（旧 WebView）：缺失 toSorted/toReversed/toSpliced/with 时安装且不改原数组', () => {
  const saved = {};
  for (const name of ['toSorted', 'toReversed', 'toSpliced', 'with']) {
    saved[name] = Array.prototype[name];
    delete Array.prototype[name];
  }
  try {
    runPolyfill();
    const src = [3, 1, 2];
    assert.deepEqual(src.toSorted(), [1, 2, 3], 'toSorted 升序');
    assert.deepEqual(src.toSorted((a, b) => b - a), [3, 2, 1], 'toSorted 接受比较器');
    assert.deepEqual(src, [3, 1, 2], '不改原数组');
    assert.deepEqual(src.toReversed(), [2, 1, 3], 'toReversed');
    assert.deepEqual(src.toSpliced(1, 1), [3, 2], 'toSpliced 删除');
    assert.deepEqual(src.with(0, 9), [9, 1, 2], 'with 替换');
    assert.deepEqual(src, [3, 1, 2], 'with 不改原数组');
  } finally {
    for (const [name, fn] of Object.entries(saved)) {
      if (fn === undefined) delete Array.prototype[name];
      else Array.prototype[name] = fn;
    }
  }
});

test('polyfill（旧 WebView）：缺失 findLast/findLastIndex/Object.groupBy/Map.groupBy 时安装', () => {
  const savedFindLast = Array.prototype.findLast;
  const savedFindLastIndex = Array.prototype.findLastIndex;
  const savedObjGroupBy = Object.groupBy;
  const savedMapGroupBy = Map.groupBy;
  try {
    delete Array.prototype.findLast;
    delete Array.prototype.findLastIndex;
    delete Object.groupBy;
    delete Map.groupBy;
    runPolyfill();
    assert.equal([1, 2, 3].findLast((n) => n < 3), 2, 'findLast 从后往前找');
    assert.equal([1, 2, 3].findLastIndex((n) => n < 3), 1, 'findLastIndex');
    const grouped = Object.groupBy([1, 2, 3, 4], (n) => (n % 2 ? 'odd' : 'even'));
    assert.deepEqual(grouped.odd, [1, 3], 'Object.groupBy 分组');
    assert.deepEqual(grouped.even, [2, 4], 'Object.groupBy 分组');
    const mapGrouped = Map.groupBy([1, 2, 3, 4], (n) => (n % 2 ? 'odd' : 'even'));
    assert.deepEqual(mapGrouped.get('odd'), [1, 3], 'Map.groupBy 返回 Map');
  } finally {
    if (savedFindLast === undefined) delete Array.prototype.findLast;
    else Array.prototype.findLast = savedFindLast;
    if (savedFindLastIndex === undefined) delete Array.prototype.findLastIndex;
    else Array.prototype.findLastIndex = savedFindLastIndex;
    if (savedObjGroupBy === undefined) delete Object.groupBy;
    else Object.groupBy = savedObjGroupBy;
    if (savedMapGroupBy === undefined) delete Map.groupBy;
    else Map.groupBy = savedMapGroupBy;
  }
});

test('polyfill（旧 WebView）：缺失 structuredClone/Object.hasOwn/String.isWellFormed 时安装', () => {
  const savedClone = globalThis.structuredClone;
  const savedHasOwn = Object.hasOwn;
  const savedIsWellFormed = String.prototype.isWellFormed;
  const savedToWellFormed = String.prototype.toWellFormed;
  try {
    delete globalThis.structuredClone;
    delete Object.hasOwn;
    delete String.prototype.isWellFormed;
    delete String.prototype.toWellFormed;
    runPolyfill();
    assert.deepEqual(globalThis.structuredClone({ a: [1, { b: 2 }] }), { a: [1, { b: 2 }] }, '深拷贝普通对象');
    assert.equal(Object.hasOwn({ x: 1 }, 'x'), true, 'hasOwn 自有属性');
    assert.equal(Object.hasOwn({}, 'toString'), false, 'hasOwn 不算原型链');
    assert.equal('abc'.isWellFormed(), true, '正常字符串 isWellFormed');
    assert.equal('\uD800'.isWellFormed(), false, '孤立代理项 not well formed');
    assert.equal('\uD800'.toWellFormed(), '\uFFFD', 'toWellFormed 替换孤立代理项');
  } finally {
    if (savedClone === undefined) delete globalThis.structuredClone;
    else globalThis.structuredClone = savedClone;
    if (savedHasOwn === undefined) delete Object.hasOwn;
    else Object.hasOwn = savedHasOwn;
    if (savedIsWellFormed === undefined) delete String.prototype.isWellFormed;
    else String.prototype.isWellFormed = savedIsWellFormed;
    if (savedToWellFormed === undefined) delete String.prototype.toWellFormed;
    else String.prototype.toWellFormed = savedToWellFormed;
  }
});
