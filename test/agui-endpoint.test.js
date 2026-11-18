// AG-UI 端点：鉴权、本地短路、SSE 事件映射。
// 契约测试用真实 node:http server + 假上游 + 注入的 startRun（不依赖真机宿主服务）。

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { createHash } from 'node:crypto';

import { createPocketProxy } from '../lib/proxy.mjs';
import {
  AGUI_RUN_PATH,
  aguiEventFromAssistantFrame,
  extractUserText,
  createAguiHub,
} from '../lib/agui.mjs';

function withBodyHeaders(headers, body) {
  const h = { ...headers };
  if (body) h['content-length'] = Buffer.byteLength(body);
  return h;
}

function request(port, path, { method = 'GET', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers: withBodyHeaders(headers, body) }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

// SSE：一直读到 RUN_FINISHED / RUN_ERROR 帧再收尾，避免等长连接超时。
function runSse(port, { headers, body }) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, path: AGUI_RUN_PATH, method: 'POST', headers: withBodyHeaders(headers, body) },
      (res) => {
        let seen = '';
        res.on('data', (chunk) => {
          seen += chunk.toString('utf8');
          if (seen.includes('RUN_FINISHED') || seen.includes('RUN_ERROR')) {
            req.destroy();
            resolve({ status: res.statusCode, headers: res.headers, body: seen });
          }
        });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: seen }));
      },
    );
    req.on('error', (err) => {
      if (err.code === 'ECONNRESET') return;
      reject(err);
    });
    if (body) req.write(body);
    req.end();
  });
}

const json = (obj) => JSON.stringify(obj);
const sseHeaders = { 'content-type': 'application/json' };

test('assistant-stream frame 映射成 AG-UI 事件：start / text-delta / end', () => {
  const meta = { messageId: 'm1', threadId: 's1', runId: 'r1' };
  assert.deepEqual(aguiEventFromAssistantFrame({ type: 'start' }, meta), {
    type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant', threadId: 's1', runId: 'r1',
  });
  assert.deepEqual(
    aguiEventFromAssistantFrame({ type: 'chunk', chunk: { type: 'text-delta', index: 0, text: '你好' } }, meta),
    { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: '你好', threadId: 's1', runId: 'r1' },
  );
  assert.deepEqual(aguiEventFromAssistantFrame({ type: 'end' }, meta), {
    type: 'TEXT_MESSAGE_END', messageId: 'm1', threadId: 's1', runId: 'r1',
  });
});

test('非文本 chunk 与未知 frame 不产生事件', () => {
  const meta = { messageId: 'm1', threadId: 's1', runId: 'r1' };
  assert.equal(aguiEventFromAssistantFrame({ type: 'chunk', chunk: { type: 'tool-call' } }, meta), null);
  assert.equal(aguiEventFromAssistantFrame({ type: 'mystery' }, meta), null);
  assert.equal(aguiEventFromAssistantFrame(null, meta), null);
});

test('extractUserText 兼容字符串与 content 数组，取最后一条 user 消息', () => {
  assert.equal(extractUserText([
    { role: 'user', content: '第一轮' },
    { role: 'assistant', content: '回应' },
    { role: 'user', content: [{ type: 'text', text: '第二轮' }] },
  ]), '第二轮');
  assert.equal(extractUserText([]), '');
  assert.equal(extractUserText([{ role: 'user', content: [] }]), '');
});

test('AG-UI run 端点：未登录 401，登录后 SSE 事件齐全且不转发上游', async () => {
  let upstreamHits = 0;
  const up = createServer((req, res) => {
    upstreamHits += 1;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html><body>upstream</body></html>');
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));

  const TOKEN = 'abcd1234';
  const SK = 'sk-agui';
  const cookie = `dsh_pocket_token=${createHash('sha256').update(`${TOKEN}:${SK}`).digest('hex')}`;
  const hub = createAguiHub({
    startRun: async (input, emit) => {
      emit({ type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' });
      emit({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: '你好' });
      emit({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: '世界' });
      emit({ type: 'TEXT_MESSAGE_END', messageId: 'm1' });
    },
  });
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.address().port },
    auth: { getToken: () => TOKEN, isProtected: () => true, sessionKey: SK },
    agui: hub,
  });

  try {
    const publicHost = { Host: 'abc.trycloudflare.com', ...sseHeaders };
    const denied = await request(proxy.port, AGUI_RUN_PATH, {
      method: 'POST', headers: publicHost, body: json({ threadId: 's1', messages: [] }),
    });
    assert.equal(denied.status, 401, 'AG-UI 端点不能绕过访问密码');

    const ok = await runSse(proxy.port, {
      headers: { ...publicHost, Cookie: cookie, 'content-type': 'application/json' },
      body: json({ threadId: 's1', runId: 'r1', messages: [{ role: 'user', content: '你好' }] }),
    });
    assert.equal(ok.status, 200);
    assert.match(ok.headers['content-type'], /text\/event-stream/);
    assert.match(ok.body, /RUN_STARTED/);
    assert.match(ok.body, /TEXT_MESSAGE_START/);
    assert.match(ok.body, /"delta":"你好"/);
    assert.match(ok.body, /"delta":"世界"/);
    assert.match(ok.body, /TEXT_MESSAGE_END/);
    assert.match(ok.body, /RUN_FINISHED/);
    assert.equal(upstreamHits, 0, 'AG-UI 是本地端点，不转发上游');
  } finally {
    hub.stop();
    await proxy.close();
    await new Promise((r) => up.close(r));
  }
});

test('AG-UI run 端点：非 POST 请求 404，非法 JSON 400（都不转发上游）', async () => {
  const TOKEN = 'abcd1234';
  const SK = 'sk-agui';
  const hub = createAguiHub({ startRun: async () => ({}) });
  let upstreamHits = 0;
  const up = createServer((req, res) => { upstreamHits += 1; res.writeHead(200); res.end('up'); });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const proxy = await createPocketProxy({
    port: 0, host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.address().port },
    auth: { getToken: () => TOKEN, isProtected: () => true, sessionKey: SK },
    agui: hub,
  });
  const cookie = `dsh_pocket_token=${createHash('sha256').update(`${TOKEN}:${SK}`).digest('hex')}`;
  const publicHost = { Host: 'abc.trycloudflare.com' };
  try {
    const notPost = await request(proxy.port, AGUI_RUN_PATH, { method: 'GET', headers: { ...publicHost, Cookie: cookie } });
    assert.equal(notPost.status, 404, 'GET 不是 run 请求');
    const badJson = await request(proxy.port, AGUI_RUN_PATH, {
      method: 'POST', headers: { ...publicHost, Cookie: cookie, 'content-type': 'application/json' }, body: '{not json',
    });
    assert.equal(badJson.status, 400, '非法 JSON 应 400');
    assert.match(badJson.body, /invalid-input/);
    assert.equal(upstreamHits, 0);
  } finally {
    hub.stop();
    await proxy.close();
    await new Promise((r) => up.close(r));
  }
});

test('startRun 抛错：SSE 收到 RUN_ERROR，不等于成功结束', async () => {
  const hub = createAguiHub({
    startRun: async () => { throw new Error('send failed | 发送失败'); },
  });
  let upstreamHits = 0;
  const up = createServer((req, res) => { upstreamHits += 1; res.writeHead(200); res.end('up'); });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const proxy = await createPocketProxy({
    port: 0, host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.address().port },
    agui: hub,
  });
  try {
    const res = await runSse(proxy.port, {
      headers: { Host: 'localhost', 'content-type': 'application/json' },
      body: json({ threadId: 's1', runId: 'r1', messages: [{ role: 'user', content: 'x' }] }),
    });
    assert.match(res.body, /RUN_ERROR/);
    assert.doesNotMatch(res.body, /RUN_FINISHED/);
  } finally {
    hub.stop();
    await proxy.close();
    await new Promise((r) => up.close(r));
  }
});

test('AG-UI run 端点 historyOnly：MESSAGES_SNAPSHOT 回传分页游标 hasMore/oldestSeq，透传 beforeSeq/maxMessages', async () => {
  let receivedInput = null;
  const hub = createAguiHub({
    loadHistory: async (input) => {
      receivedInput = input;
      return {
        messages: [{ id: 'h1', role: 'user', content: '历史问题' }],
        hasMore: true,
        oldestSeq: 42,
      };
    },
    startRun: async () => { throw new Error('historyOnly 不应发消息'); },
  });
  const up = createServer((req, res) => { res.writeHead(200); res.end('up'); });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const proxy = await createPocketProxy({
    port: 0, host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.address().port },
    auth: { getToken: () => 't', isProtected: () => false, sessionKey: 'sk' },
    agui: hub,
  });
  try {
    const res = await runSse(proxy.port, {
      headers: { Host: 'localhost', 'content-type': 'application/json' },
      body: json({
        threadId: 't1', runId: 'r-page', sessionId: 's-page', historyOnly: true,
        beforeSeq: 100, maxMessages: 20, messages: [],
      }),
    });
    assert.equal(receivedInput.beforeSeq, 100, 'beforeSeq 要透传给 loadHistory');
    assert.equal(receivedInput.maxMessages, 20, 'maxMessages 要透传给 loadHistory');
    assert.match(res.body, /"hasMore":true/, '快照要带 hasMore 供前端判断是否还有更早消息');
    assert.match(res.body, /"oldestSeq":42/, '快照要带 oldestSeq 供上拉加载游标');
    assert.match(res.body, /RUN_FINISHED/);
    assert.doesNotMatch(res.body, /RUN_ERROR/);
  } finally {
    hub.stop();
    await proxy.close();
    await new Promise((r) => up.close(r));
  }
});

test('AG-UI run 端点 historyOnly：回放 committed 历史为 MESSAGES_SNAPSHOT，不发消息不占写锁', async () => {
  const history = [
    { id: 'h1', role: 'user', content: '历史问题' },
    { id: 'h2', role: 'assistant', content: '历史回答' },
  ];
  let startRunCalls = 0;
  let loadHistoryCalls = 0;
  const hub = createAguiHub({
    loadHistory: async (input) => {
      loadHistoryCalls += 1;
      assert.equal(input.sessionId, 's-history', 'loadHistory 要拿到 DSH 会话 id');
      return history;
    },
    startRun: async () => { startRunCalls += 1; throw new Error('historyOnly 不应发消息'); },
  });
  let upstreamHits = 0;
  const up = createServer((req, res) => { upstreamHits += 1; res.writeHead(200); res.end('up'); });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const proxy = await createPocketProxy({
    port: 0, host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.address().port },
    agui: hub,
  });
  try {
    const res = await runSse(proxy.port, {
      headers: { Host: 'localhost', 'content-type': 'application/json' },
      body: json({ threadId: 't1', runId: 'r-hist', sessionId: 's-history', historyOnly: true, messages: [] }),
    });
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /text\/event-stream/);
    assert.match(res.body, /event: MESSAGES_SNAPSHOT/, '历史回放要用 AG-UI 标准 MESSAGES_SNAPSHOT 事件');
    assert.match(res.body, /"role":"user"/, '快照要带历史 user 消息');
    assert.match(res.body, /历史回答/, '快照要带历史 assistant 消息');
    assert.match(res.body, /RUN_FINISHED/);
    assert.doesNotMatch(res.body, /RUN_ERROR/);
    assert.equal(startRunCalls, 0, 'historyOnly 不能调 startRun（会发消息+占写锁）');
    assert.equal(loadHistoryCalls, 1, 'historyOnly 必须调 loadHistory');
    assert.equal(upstreamHits, 0, 'AG-UI 是本地端点，不转发上游');
  } finally {
    hub.stop();
    await proxy.close();
    await new Promise((r) => up.close(r));
  }
});
