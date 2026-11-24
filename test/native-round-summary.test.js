// 会话总结卡片取数端点：轮次选择、POST body 兼容、产物 size 现取、上游失败不伪装空。
// 纯聚合口径在 test/round-summary.test.js；接线在 test/guards/native-round-summary.test.js。

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { createNativeRoundSummary, NATIVE_ROUND_SUMMARY_PATH } from '../lib/native/round-summary.mjs';
import { createPocketProxy } from '../lib/proxy.mjs';

const packagePath = fileURLToPath(new URL('../package.json', import.meta.url));

/** 一条真人 user 事件（deriveTurns 只认 source.kind === 'user'）。 */
function userEvent(text, time) {
  return { type: 'user/message', time, data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } };
}

/** 一条 assistant 事件，带 usage 与可选工具调用。 */
function assistantEvent(text, time, usage, toolCallId = '') {
  const content = [{ type: 'text', text }];
  if (toolCallId) content.push({ type: 'tool-call', id: toolCallId, name: 'read', arguments: '{}' });
  return { type: 'assistant/message', time, data: { message: { content }, usage } };
}

function toolResult(callId, time) {
  return { type: 'tool/result', time, data: { message: { name: 'read', toolCallId: callId, content: 'ok' } } };
}

/** 两轮完整事件：轮 1 有一次工具调用，轮 2 没有。 */
function twoRounds() {
  return [
    userEvent('第一轮', 1000),
    { type: 'tool/call', time: 1500, data: { name: 'read', callId: 'c1', arguments: '{}' } },
    toolResult('c1', 3000),
    assistantEvent('答一', 4500, { inputTokens: 100, outputTokens: 40, at: 4500 }),
    userEvent('第二轮', 5000),
    assistantEvent('答二', 6000, { inputTokens: 20, outputTokens: 10, at: 6000 }),
  ];
}

function fakeRes() {
  return {
    status: 0, headers: null, body: '',
    writeHead(code, headers) { this.status = code; this.headers = headers; },
    end(text) { this.body = String(text ?? ''); },
  };
}

function fakePost(url, body) {
  return {
    url,
    method: 'POST',
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); },
  };
}

function makeHandler({ events = twoRounds(), historyOk = true, artifacts, artifactsOk = true } = {}) {
  return createNativeRoundSummary({
    nativeHistory: { readEvents: async () => ({ ok: historyOk, events }) },
    artifactsHub: {
      snapshot: async () => {
        if (!artifactsOk) throw new Error('artifacts down');
        return { artifacts: artifacts ?? [] };
      },
    },
  });
}

test('GET 缺省取最新 assistant turn，round 为真人轮号', async () => {
  const res = fakeRes();
  await makeHandler().handleRequest({ url: `${NATIVE_ROUND_SUMMARY_PATH}?sessionId=s1`, method: 'GET' }, res);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  const out = JSON.parse(res.body);
  assert.equal(out.ok, true);
  assert.equal(out.summary.round, 2, '缺省取第二轮');
  assert.equal(out.summary.tokens.input, 20);
  assert.equal(out.summary.durationMs, 1000);
});

test('turn 指定 1-based 轮号时精确取该轮，Top5 来自工具块耗时', async () => {
  const res = fakeRes();
  await makeHandler().handleRequest({ url: `${NATIVE_ROUND_SUMMARY_PATH}?sessionId=s1&turn=1`, method: 'GET' }, res);
  const out = JSON.parse(res.body);
  assert.equal(out.summary.round, 1);
  assert.equal(out.summary.tools, 1);
  assert.deepEqual(out.summary.top.map((x) => x.name), ['read']);
  assert.equal(out.summary.top[0].durationMs, 1500);
});

test('多 step 一轮的多份 usage 累加，不被 deriveTurns 的覆盖写丢掉', async () => {
  const events = [
    userEvent('多步问题', 1000),
    assistantEvent('第一步', 2000, { inputTokens: 100, outputTokens: 10, at: 2000 }),
    assistantEvent('第二步', 3000, { inputTokens: 50, cacheReadTokens: 20, outputTokens: 5, at: 3000 }),
  ];
  const res = fakeRes();
  await makeHandler({ events }).handleRequest({ url: `${NATIVE_ROUND_SUMMARY_PATH}?sessionId=s1`, method: 'GET' }, res);
  const out = JSON.parse(res.body);
  assert.equal(out.summary.tokens.input, 150, '两份 usage 的 input 要累加');
  assert.equal(out.summary.tokens.output, 15);
  assert.equal(out.summary.tokens.total, 185);
  assert.equal(out.summary.durationMs, 2000, 'endedAt 取最后一份 usage 的时间');
});

test('turn=0 或非法值回退到最新一轮', async () => {
  for (const value of ['0', '-1', 'abc']) {
    const res = fakeRes();
    await makeHandler().handleRequest({ url: `${NATIVE_ROUND_SUMMARY_PATH}?sessionId=s1&turn=${value}`, method: 'GET' }, res);
    assert.equal(JSON.parse(res.body).summary.round, 2, `turn=${value} 应按未指定处理`);
  }
});

test('指定不存在的轮号回 ok:false，不伪装成空摘要', async () => {
  const res = fakeRes();
  await makeHandler().handleRequest({ url: `${NATIVE_ROUND_SUMMARY_PATH}?sessionId=s1&turn=99`, method: 'GET' }, res);
  const out = JSON.parse(res.body);
  assert.equal(out.ok, false);
  assert.equal(out.error, 'turn-not-found');
  assert.equal(out.summary, null);
});

test('POST 从 JSON body 读 sessionId 与 turn（网页 Tauri ipc-fetch 契约）', async () => {
  const res = fakeRes();
  const req = fakePost(NATIVE_ROUND_SUMMARY_PATH, { sessionId: 's1', turn: 1 });
  await makeHandler().handleRequest(req, res);
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).summary.round, 1);
});

test('query 优先于 body，同名时以 query 为准', async () => {
  const res = fakeRes();
  const req = fakePost(`${NATIVE_ROUND_SUMMARY_PATH}?sessionId=s1&turn=2`, { sessionId: 'other', turn: 1 });
  await makeHandler().handleRequest(req, res);
  assert.equal(JSON.parse(res.body).summary.round, 2);
});

test('产物 size 由 stat 现取，失败给 null，且不改 hub 内部结构', async () => {
  const hubArtifact = Object.freeze({ name: 'pkg.json', path: packagePath, turn: 2, source: 'delivered' });
  const missing = Object.freeze({ name: 'gone.txt', path: '/no/such/file/round-summary.txt', turn: 2, source: 'changed' });
  const res = fakeRes();
  await makeHandler({ artifacts: [hubArtifact, missing] }).handleRequest({
    url: `${NATIVE_ROUND_SUMMARY_PATH}?sessionId=s1`, method: 'GET',
  }, res);
  const arts = JSON.parse(res.body).summary.artifacts;
  assert.equal(arts.length, 2);
  assert.ok(arts[0].size > 0, '真实文件应拿到 stat.size');
  assert.equal(arts[1].size, null, 'stat 失败给 null');
  assert.equal('size' in hubArtifact, false, 'hub 内部对象保持原样');
});

test('上游 events 失败与产物快照失败都回 ok:false，不伪装空会话', async () => {
  const badHistory = fakeRes();
  await makeHandler({ historyOk: false }).handleRequest({ url: `${NATIVE_ROUND_SUMMARY_PATH}?sessionId=s1`, method: 'GET' }, badHistory);
  assert.equal(JSON.parse(badHistory.body).error, 'history-unavailable');

  const badArtifacts = fakeRes();
  await makeHandler({ artifactsOk: false }).handleRequest({ url: `${NATIVE_ROUND_SUMMARY_PATH}?sessionId=s1`, method: 'GET' }, badArtifacts);
  assert.equal(JSON.parse(badArtifacts.body).error, 'artifacts-unavailable');
});

test('404 路径不符，400 缺 sessionId', async () => {
  const h = makeHandler();
  const wrong = fakeRes();
  await h.handleRequest({ url: '/__dsh-pocket/native/other?sessionId=s1', method: 'GET' }, wrong);
  assert.equal(wrong.status, 404);

  const empty = fakeRes();
  await h.handleRequest({ url: NATIVE_ROUND_SUMMARY_PATH, method: 'GET' }, empty);
  assert.equal(empty.status, 400);
});

/** 起一个最小代理：验证 GET/POST 带 ?token= 都本地短路，不转发上游。 */
async function withProxy(run) {
  let upstreamHits = 0;
  const up = createServer((_req, res) => {
    upstreamHits += 1;
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html>upstream</html>');
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const TOKEN = 'abcd1234';
  const SK = 'sk-round-summary';
  const cookieOf = (token) => createHash('sha256').update(`${token}:${SK}`).digest('hex');
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.address().port },
    auth: { getToken: () => TOKEN, isProtected: () => true, sessionKey: SK },
    nativeRoundSummary: makeHandler(),
  });
  try {
    await run({ port: proxy.port, TOKEN, cookieOf, hits: () => upstreamHits });
  } finally {
    await proxy.close();
    await new Promise((r) => up.close(r));
  }
}

function request(port, path, headers = {}, body = '') {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method: body ? 'POST' : 'GET', headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('代理：GET 与 POST 带 ?token= 都命中摘要端点，未登录 401，且不转发上游', async () => {
  await withProxy(async ({ port, TOKEN, hits }) => {
    const denied = await request(port, `${NATIVE_ROUND_SUMMARY_PATH}?sessionId=s1`, { Host: 'abc.trycloudflare.com' });
    assert.equal(denied.status, 401);

    const got = await request(port, `${NATIVE_ROUND_SUMMARY_PATH}?sessionId=s1&token=${TOKEN}`, {
      Host: 'abc.trycloudflare.com', Accept: 'application/json',
    });
    assert.equal(got.status, 200);
    assert.equal(JSON.parse(got.body).summary.round, 2);

    const posted = await request(port, `${NATIVE_ROUND_SUMMARY_PATH}?token=${TOKEN}`, {
      Host: 'abc.trycloudflare.com', Accept: 'application/json', 'content-type': 'application/json',
    }, JSON.stringify({ sessionId: 's1', turn: 1 }));
    assert.equal(posted.status, 200);
    assert.equal(JSON.parse(posted.body).summary.round, 1);
    assert.equal(hits(), 0, '摘要端点必须本地短路');
  });
});
