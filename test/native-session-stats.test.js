// 原生底栏四项统计：投影 values → 底栏读数的折算口径，与端点形状。
// 口径必须与宿主 UI 一致：同一个数在两个界面不能有两种算法。

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { createHash } from 'node:crypto';

import { foldSessionStats, readSessionStats, createNativeStats, NATIVE_STATS_PATH } from '../lib/native/session-stats.mjs';
import { createPocketProxy } from '../lib/proxy.mjs';

/** 一份投影齐全的 values：四个数都算得出来。 */
function fullValues() {
  return {
    tokenUsage: { uncachedInputTokens: 1200, outputTokens: 900, cacheReadTokens: 8000, cacheWriteTokens: 800 },
    sessionStats: { turns: 6, steps: 17, llmMs: 4200, toolMs: 900, ttftMs: 300, ttftSteps: 4, decodeMs: 100000, decodeTokens: 18300 },
    contextPressure: { contextWindow: 200000, pressureTokens: 41000, projectedTokens: 45000 },
  };
}

test('投影齐全时四个值都算对', () => {
  const stats = foldSessionStats(fullValues());
  assert.equal(stats.ok, true);
  assert.equal(stats.turns, 6);
  assert.equal(stats.steps, 17);
  assert.equal(stats.tokPerSecond, 183, '18300 token / 100 s = 183 tok/s');
  assert.equal(stats.cacheHitPercent, 80, '8000 / (1200 + 8000 + 800) = 80%');
  assert.equal(stats.contextPercent, 23, '45000 / 200000 取整 = 23%');
  assert.equal(stats.contextUsedTokens, 45000);
  assert.equal(stats.contextWindow, 200000);
});

test('首 token 用时按有首 token 的步求平均', () => {
  const stats = foldSessionStats(fullValues());
  assert.equal(stats.ttftAverageMs, 75, '300 ms / 4 步 = 75 ms');

  const fine = fullValues();
  fine.sessionStats = { ...fine.sessionStats, ttftMs: 325, ttftSteps: 2 };
  assert.equal(foldSessionStats(fine).ttftAverageMs, 162.5, '保留一位小数，不吞掉 162.5 ms');
});

test('首 token 用时缺样本时是 null，不画 0 或 Infinity', () => {
  assert.equal(foldSessionStats({}).ttftAverageMs, null, '整块缺失时没有 TTFT');

  const noSteps = fullValues();
  noSteps.sessionStats.ttftSteps = 0;
  assert.equal(foldSessionStats(noSteps).ttftAverageMs, null, '0 步不能除出 Infinity');

  const noMs = fullValues();
  delete noMs.sessionStats.ttftMs;
  assert.equal(foldSessionStats(noMs).ttftAverageMs, null, '缺总耗时时不能退成 0 ms');

  const negative = fullValues();
  negative.sessionStats.ttftMs = -1;
  assert.equal(foldSessionStats(negative).ttftAverageMs, null, '负耗时按缺省处理');
});

test('contextWindow 缺省时上下文百分比是 null 而不是 0', () => {
  const values = fullValues();
  delete values.contextPressure.contextWindow;
  const stats = foldSessionStats(values);
  assert.equal(stats.contextPercent, null, '没有窗口就没有百分比，0% 会被读成「上下文空着」');
  assert.equal(stats.contextWindow, null);
  assert.equal(stats.contextUsedTokens, 45000, '已用 token 仍然可读，只是算不出比例');
});

test('projectedTokens 优先于 pressureTokens', () => {
  const values = fullValues();
  values.contextPressure = { contextWindow: 200000, pressureTokens: 41000, projectedTokens: 45000 };
  assert.equal(foldSessionStats(values).contextUsedTokens, 45000);

  values.contextPressure = { contextWindow: 200000, pressureTokens: 41000 };
  assert.equal(foldSessionStats(values).contextUsedTokens, 41000, '缺 projected 时退到当前占用');
});

test('cacheRead 全 0 时缓存命中是 null，不是 0', () => {
  // 分母不为 0 说明有输入 token，确实是 0% 命中，如实报 0。
  const measured = foldSessionStats({ tokenUsage: { uncachedInputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0 } });
  assert.equal(measured.cacheHitPercent, 0, '有输入但没命中 = 真的 0%');

  // 分母为 0 表示这条会话还没有任何输入 token：命中率无从谈起。
  // 给 0% 等于谎报一次「全未命中」，壳会把 0% 画成实测结果，所以给 null 让它隐藏。
  const unmeasured = foldSessionStats({ tokenUsage: { uncachedInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } });
  assert.equal(unmeasured.cacheHitPercent, null);
});

test('投影缺整块时对应字段是 null 而不是 0', () => {
  const stats = foldSessionStats({});
  assert.equal(stats.tokPerSecond, null);
  assert.equal(stats.cacheHitPercent, null);
  assert.equal(stats.contextPercent, null);
  assert.equal(stats.turns, null);
  assert.equal(stats.steps, null);
});

test('折函数不修改入参', () => {
  const values = Object.freeze({
    tokenUsage: Object.freeze({ uncachedInputTokens: 1200, cacheReadTokens: 8000, cacheWriteTokens: 800 }),
    sessionStats: Object.freeze({ turns: 3, steps: 8, decodeMs: 100000, decodeTokens: 18300 }),
    contextPressure: Object.freeze({ contextWindow: 200000, projectedTokens: 45000 }),
  });
  assert.doesNotThrow(() => foldSessionStats(values));
  assert.equal(values.sessionStats.turns, 3, '入参保持原样');
});

test('宿主没挂 sessionQuery 时读数为 ok:false 的全 null，不抛错', async () => {
  const stats = await readSessionStats({ get: () => null }, 'session-1');
  assert.equal(stats.ok, false);
  assert.equal(stats.turns, null);
  assert.equal(stats.tokPerSecond, null);
});

test('空会话 id 不碰宿主服务', async () => {
  let asked = 0;
  const ctx = { get: () => ({ observeSession: async () => { asked += 1; } }) };
  const stats = await readSessionStats(ctx, '  ');
  assert.equal(asked, 0);
  assert.equal(stats.ok, false);
});

test('读投影后折成统计并释放观察租约', async () => {
  let disposed = 0;
  const ctx = {
    get: (name) => (name === 'sessionQuery'
      ? {
        observeSession: async (id, options) => {
          assert.equal(id, 'session-1');
          assert.deepEqual(options, { projectionMode: 'all' }, '四项数只能走完整投影');
          return { projections: { values: fullValues() }, [Symbol.dispose]: () => { disposed += 1; } };
        },
      }
      : null),
  };
  const stats = await readSessionStats(ctx, 'session-1');
  assert.equal(stats.ok, true);
  assert.equal(stats.tokPerSecond, 183);
  assert.equal(disposed, 1, '租约必须释放，否则会话被钉在宿主投影缓存');
});

test('宿主 observeSession 抛错时降级为 ok:false，不冒泡', async () => {
  const ctx = { get: () => ({ observeSession: async () => { throw new Error('boom'); } }) };
  const stats = await readSessionStats(ctx, 'session-1');
  assert.equal(stats.ok, false);
  assert.equal(stats.contextPercent, null);
});

/** 假响应：收集 writeHead 与 end。 */
function fakeRes() {
  const res = { status: 0, headers: null, body: '', writeHead(code, headers) { this.status = code; this.headers = headers; }, end(text) { this.body = String(text ?? ''); } };
  return res;
}

test('端点回 {ok:true, stats} 并带 no-store', async () => {
  const ctx = { get: () => ({ observeSession: async () => ({ projections: { values: fullValues() }, [Symbol.dispose]: () => {} }) }) };
  const handler = createNativeStats({ ctx });
  const res = fakeRes();
  await handler.handleRequest({ url: `${NATIVE_STATS_PATH}?sessionId=session-1` }, res);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  const body = JSON.parse(res.body);
  assert.equal(body.ok, true);
  assert.equal(body.stats.tokPerSecond, 183);
  assert.equal(body.stats.cacheHitPercent, 80);
  assert.equal(body.stats.ttftAverageMs, 75, '统计端点要带首 token 平均，壳不用另拉总结卡');
});

test('端点缺 sessionId 时回 400', async () => {
  const handler = createNativeStats({ ctx: null });
  const res = fakeRes();
  await handler.handleRequest({ url: NATIVE_STATS_PATH }, res);
  assert.equal(res.status, 400);
  assert.equal(JSON.parse(res.body).ok, false);
});

test('端点路径不符时回 404', async () => {
  const handler = createNativeStats({ ctx: null });
  const res = fakeRes();
  await handler.handleRequest({ url: '/__dsh-pocket/native/other?sessionId=x' }, res);
  assert.equal(res.status, 404);
});

/** 发一个 HTTP 请求，收 status / headers / body。 */
function request(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** 起一个最小代理：上游只记命中次数，原生统计端点应当本地短路。 */
async function withProxy(run) {
  let upstreamHits = 0;
  const up = createServer((req, res) => {
    upstreamHits += 1;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html><body>upstream</body></html>');
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));

  const TOKEN = 'abcd1234';
  const SK = 'sk-native-stats';
  const cookieOf = (token) => createHash('sha256').update(`${token}:${SK}`).digest('hex');
  const ctx = {
    get: () => ({
      observeSession: async () => ({ projections: { values: fullValues() }, [Symbol.dispose]: () => {} }),
    }),
  };
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.address().port },
    auth: { getToken: () => TOKEN, isProtected: () => true, sessionKey: SK },
    nativeStats: createNativeStats({ ctx }),
  });

  try {
    await run({ port: proxy.port, cookieOf, TOKEN, hits: () => upstreamHits });
  } finally {
    await proxy.close();
    await new Promise((r) => up.close(r));
  }
}

const publicHost = { Host: 'abc.trycloudflare.com', Accept: 'application/json' };

test('统计端点：未登录 401，登录后 200 且不转发上游', async () => {
  await withProxy(async ({ port, cookieOf, TOKEN, hits }) => {
    const denied = await request(port, `${NATIVE_STATS_PATH}?sessionId=session-1`, publicHost);
    assert.equal(denied.status, 401, '统计属于会话私人信息，不能白拿');

    const ok = await request(port, `${NATIVE_STATS_PATH}?sessionId=session-1`, {
      ...publicHost,
      Cookie: `dsh_pocket_token=${cookieOf(TOKEN)}`,
    });
    assert.equal(ok.status, 200);
    assert.match(ok.headers['content-type'], /application\/json/);
    const body = JSON.parse(ok.body);
    assert.equal(body.ok, true);
    assert.equal(body.stats.tokPerSecond, 183);
    assert.equal(hits(), 0, '原生端点必须本地短路，不能打到上游');
  });
});

test('显式 null 与缺省字段都折成 null，不被当成 0', () => {
  const stats = foldSessionStats({
    tokenUsage: { uncachedInputTokens: null, cacheReadTokens: 100, cacheWriteTokens: 0 },
    sessionStats: { turns: null, steps: 0, decodeTokens: 0, decodeMs: 0 },
    contextPressure: { contextWindow: null, pressureTokens: null },
  });
  assert.equal(stats.turns, null, 'null 是「没有」，不能折成 0 轮');
  assert.equal(stats.steps, 0, '0 是「测到零步」，必须保留');
  assert.equal(stats.cacheHitPercent, null, '缺一项分母就无法算命中率');
  assert.equal(stats.contextPercent, null);
  assert.equal(stats.contextUsedTokens, null);
  assert.equal(stats.updatedAt, null);
});
