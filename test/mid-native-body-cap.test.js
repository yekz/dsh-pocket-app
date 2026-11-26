// M-13 先红：round-summary 的 POST body 无上限，超大请求会一路读到 JSON.parse。
// 兄弟端点（cancel / queue / attachment）都按字节封顶并回 413 body-too-large。
// 这里钉住：超限要有明确错误响应，未超限的 body 仍按 UTF-8 字节正确解码。

import test from 'node:test';
import assert from 'node:assert/strict';

import { createNativeRoundSummary, NATIVE_ROUND_SUMMARY_PATH } from '../lib/native/round-summary.mjs';

const MAX_BODY_BYTES = 64 * 1024;

function fakeRes() {
  return {
    status: 0, body: '',
    writeHead(code) { this.status = code; },
    end(text) { this.body = String(text ?? ''); },
  };
}

function postReq(chunks) {
  return {
    url: NATIVE_ROUND_SUMMARY_PATH,
    method: 'POST',
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield Buffer.from(chunk);
    },
  };
}

function makeHandler() {
  const reads = [];
  const handler = createNativeRoundSummary({
    nativeHistory: {
      readEvents: async (...args) => { reads.push(args); return { ok: true, events: [] }; },
    },
    artifactsHub: { snapshot: async () => ({ artifacts: [] }) },
  });
  return { handler, reads };
}

test('POST body 超过上限回 413 body-too-large，且不读历史', async () => {
  const { handler, reads } = makeHandler();
  const res = fakeRes();
  const chunks = [
    JSON.stringify({ sessionId: 's1' }),
    'x'.repeat(MAX_BODY_BYTES),
    'x'.repeat(MAX_BODY_BYTES),
  ];
  await handler.handleRequest(postReq(chunks), res);
  assert.equal(res.status, 413, '超限必须是 413，不是 400 或 200');
  assert.deepEqual(JSON.parse(res.body), { ok: false, error: 'body-too-large' });
  assert.equal(reads.length, 0, '超限请求不该触发宿主历史读取');
});

test('刚好等于上限的 body 照常处理，不误报超限', async () => {
  const { handler } = makeHandler();
  const empty = JSON.stringify({ sessionId: 's1', pad: '' });
  const pad = 'a'.repeat(MAX_BODY_BYTES - Buffer.byteLength(empty));
  const body = JSON.stringify({ sessionId: 's1', pad });
  assert.equal(Buffer.byteLength(body), MAX_BODY_BYTES, '本用例必须正好压在边界上');
  const res = fakeRes();
  await handler.handleRequest(postReq([body]), res);
  assert.notEqual(res.status, 413, '边界值不能被当成超限');
  assert.equal(res.status, 200);
});

test('多字节字符被拆到两个 chunk 时仍正确解码 sessionId', async () => {
  const { handler } = makeHandler();
  const body = Buffer.from(JSON.stringify({ sessionId: '中文会话' }), 'utf8');
  const cut = body.indexOf(Buffer.from('文', 'utf8')) + 1;
  const res = fakeRes();
  await handler.handleRequest(postReq([body.subarray(0, cut), body.subarray(cut)]), res);
  assert.equal(res.status, 200);
  const out = JSON.parse(res.body);
  assert.equal(out.error, 'turn-not-found', '能解析 body 才会走到取轮阶段，而不是 invalid body');
});

test('超限前先到的非法 JSON 仍是 400，不串成 body-too-large', async () => {
  const { handler } = makeHandler();
  const res = fakeRes();
  await handler.handleRequest(postReq(['{not json']), res);
  assert.equal(res.status, 400);
  assert.deepEqual(JSON.parse(res.body), { ok: false, error: 'body 必须是 JSON 对象' });
});
