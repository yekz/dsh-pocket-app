// L-5 先红：send.mjs 的 body 上限写死 12 MiB，但合法输入允许 4 张 4 MiB base64 图。
// 3 张满额图加信封就超过 12 MiB，字节检查先于单图 / 张数校验触发，
// 把本来合法的请求误挡成 413 body-too-large。这里钉住上限必须容纳文档化的最大合法输入。

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_BODY_BYTES,
  MAX_IMAGE_BASE64_CHARS,
  MAX_IMAGES,
  NATIVE_SEND_PATH,
  createNativeSend,
} from '../lib/native/send.mjs';

function fakeRes() {
  return {
    statusCode: null,
    body: '',
    writeHead(code) { this.statusCode = code; },
    end(text) { this.body = String(text ?? ''); },
  };
}

function fakeReq(text) {
  return {
    url: NATIVE_SEND_PATH,
    method: 'POST',
    async *[Symbol.asyncIterator]() { yield text; },
  };
}

function handlerWith(calls) {
  const apiProxy = {
    sessions: {
      prompt: async (...args) => {
        calls.push(args);
        return { result: { ok: true } };
      },
    },
  };
  return createNativeSend({ ctx: { get: (name) => (name === 'apiProxy' ? apiProxy : null) } });
}

/** 生成 n 张刚好不超单图上限的合法图片。 */
function images(n) {
  const data = 'A'.repeat(MAX_IMAGE_BASE64_CHARS);
  return Array.from({ length: n }, () => ({ type: 'image', data }));
}

test('上限必须至少容纳「最多张数 × 单图上限」，不能再写死 12 MiB', () => {
  assert.ok(
    MAX_BODY_BYTES > MAX_IMAGES * MAX_IMAGE_BASE64_CHARS,
    `body 上限 ${MAX_BODY_BYTES} 必须大于 ${MAX_IMAGES} 张满额图 ${MAX_IMAGES * MAX_IMAGE_BASE64_CHARS} 字节`,
  );
});

test('三张满额 4 MiB 图加信封是合法输入，不被 body 上限挡成 413', async () => {
  const calls = [];
  const send = handlerWith(calls);
  const res = fakeRes();
  await send.handleRequest(fakeReq(JSON.stringify({ sessionId: 's-1', text: '', parts: images(3) })), res);
  assert.equal(res.statusCode, 200, '3 张满额图在合法范围内，不应回 413 body-too-large');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0].payload.content.length, 3);
});

test('四张满额图（张数上限）也在 body 上限之内', async () => {
  const calls = [];
  const send = handlerWith(calls);
  const res = fakeRes();
  await send.handleRequest(fakeReq(JSON.stringify({ sessionId: 's-1', text: '', parts: images(4) })), res);
  assert.equal(res.statusCode, 200, `${MAX_IMAGES} 张满额图是文档允许的合法上限`);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0].payload.content.length, MAX_IMAGES);
});

test('单图超限仍回 413 且说明是图片原因，不串成 body-too-large', async () => {
  const calls = [];
  const send = handlerWith(calls);
  const res = fakeRes();
  await send.handleRequest(fakeReq(JSON.stringify({
    sessionId: 's-1',
    text: '大图',
    parts: [{ type: 'image', data: 'A'.repeat(MAX_IMAGE_BASE64_CHARS + 1) }],
  })), res);
  assert.equal(res.statusCode, 413);
  assert.match(String(JSON.parse(res.body).error), /图片|image/i);
  assert.equal(calls.length, 0);
});

test('仍超过新上限的 body 照旧回 413 body-too-large', async () => {
  const calls = [];
  const send = handlerWith(calls);
  const res = fakeRes();
  await send.handleRequest(fakeReq('x'.repeat(MAX_BODY_BYTES + 1)), res);
  assert.equal(res.statusCode, 413);
  assert.equal(JSON.parse(res.body).error, 'body-too-large');
  assert.equal(calls.length, 0);
});
