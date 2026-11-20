// 原生发消息端点：只服务 Android 原生模式；先把验收用例写成红的（铁律 2），再实现 lib/native/send.mjs。
// 参照 test/native-proxy-mount.test.js 的写法：真实请求打到 handler 上，不靠源码文本匹配端点行为。

import test from 'node:test';
import assert from 'node:assert/strict';

import { NATIVE_SEND_PATH, createNativeSend } from '../lib/native/send.mjs';

/** 造一个记录 writeHead/end 的假 res，供 handleRequest 直接写响应。 */
function fakeRes() {
  return {
    statusCode: null,
    headers: null,
    body: null,
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers;
    },
    end(body) {
      this.body = body ?? '';
    },
  };
}

/** 造一个带 JSON body 的假 req。 */
function fakeReq(method, body, url = NATIVE_SEND_PATH) {
  const text = body === undefined ? '' : (typeof body === 'string' ? body : JSON.stringify(body));
  return { method, url, async *[Symbol.asyncIterator]() { yield text; } };
}

/** 造一个返回成功回执的 apiProxy。 */
function okCtx(calls, result = { result: { ok: true, value: null } }) {
  const apiProxy = {
    sessions: {
      prompt(...args) {
        calls.push(args);
        return Promise.resolve(result);
      },
    },
  };
  return {
    ctx: { get: (key) => (key === 'apiProxy' ? apiProxy : null) },
    apiProxy,
  };
}

test('原生发消息路径是 /__dsh-pocket/native/send', () => {
  assert.equal(NATIVE_SEND_PATH, '/__dsh-pocket/native/send');
});

test('POST body 走 apiProxy.sessions.prompt：method / content-part / requestId 回 200 ok', async () => {
  const calls = [];
  const { ctx } = okCtx(calls);
  const send = createNativeSend({ ctx });
  const res = fakeRes();
  await send.handleRequest(fakeReq('POST', { sessionId: 's-1', text: '你好' }), res);

  assert.equal(res.statusCode, 200, '成功应回 200');
  assert.deepEqual(JSON.parse(res.body), { ok: true });
  assert.equal(calls.length, 1, 'prompt 应被调用一次');
  const [arg, signal] = calls[0];
  assert.equal(arg.method, 'session.prompt');
  assert.equal(arg.payload.sessionId, 's-1');
  assert.deepEqual(arg.payload.content, [{ type: 'text', text: '你好' }]);
  assert.equal(arg.payload.requestId, arg.rpcId, 'requestId 应与 rpcId 一致，便于幂等认领');
  assert.ok(signal && typeof signal.aborted === 'boolean', '第二个参数应是 AbortSignal');
});

test('缺 sessionId 或 text 回 400 ok:false，且不调 prompt', async () => {
  const calls = [];
  const { ctx } = okCtx(calls);
  const send = createNativeSend({ ctx });
  for (const body of [{ text: '你好' }, { sessionId: 's-1' }, { sessionId: '', text: '你好' }, { sessionId: 's-1', text: '   ' }]) {
    const res = fakeRes();
    await send.handleRequest(fakeReq('POST', body), res);
    assert.equal(res.statusCode, 400, '字段缺失或空白应回 400');
    assert.equal(JSON.parse(res.body).ok, false);
    assert.ok(JSON.parse(res.body).error, '错误响应要带 error 字段');
  }
  assert.equal(calls.length, 0, '校验失败不应调 prompt');
});

test('非 POST 回 405 或 404，不调 prompt', async () => {
  const calls = [];
  const { ctx } = okCtx(calls);
  const send = createNativeSend({ ctx });
  for (const method of ['GET', 'PUT', 'DELETE']) {
    const res = fakeRes();
    await send.handleRequest(fakeReq(method, { sessionId: 's-1', text: '你好' }), res);
    assert.ok([404, 405].includes(res.statusCode), `${method} 应回 404 或 405`);
    assert.equal(JSON.parse(res.body).ok, false);
  }
  assert.equal(calls.length, 0);
});

test('路径不符回 404，不调 prompt', async () => {
  const calls = [];
  const { ctx } = okCtx(calls);
  const send = createNativeSend({ ctx });
  const res = fakeRes();
  await send.handleRequest(fakeReq('POST', { sessionId: 's-1', text: '你好' }, '/__dsh-pocket/native/other'), res);
  assert.equal(res.statusCode, 404);
  assert.equal(JSON.parse(res.body).ok, false);
  assert.equal(calls.length, 0);
});

test('JSON 解析失败回 400 ok:false', async () => {
  const calls = [];
  const { ctx } = okCtx(calls);
  const send = createNativeSend({ ctx });
  const res = fakeRes();
  await send.handleRequest(fakeReq('POST', '{not json'), res);
  assert.equal(res.statusCode, 400);
  assert.equal(JSON.parse(res.body).ok, false);
  assert.ok(JSON.parse(res.body).error);
  assert.equal(calls.length, 0);
});

test('prompt 回 result.ok === false 时回错误 JSON，不回 ok:true', async () => {
  const calls = [];
  const { ctx } = okCtx(calls, { result: { ok: false, error: { code: 'busy', message: '会话忙' } } });
  const send = createNativeSend({ ctx });
  const res = fakeRes();
  await send.handleRequest(fakeReq('POST', { sessionId: 's-1', text: '你好' }), res);
  assert.notEqual(res.statusCode, 200, '失败不应回 200');
  const body = JSON.parse(res.body);
  assert.equal(body.ok, false);
  assert.match(String(body.error), /busy|会话忙/);
});

test('上游抛异常时 handler 不崩，回 JSON 错误', async () => {
  const apiProxy = {
    sessions: {
      prompt() { throw new Error('上游挂了'); },
    },
  };
  const ctx = { get: (key) => (key === 'apiProxy' ? apiProxy : null) };
  const send = createNativeSend({ ctx });
  const res = fakeRes();
  await send.handleRequest(fakeReq('POST', { sessionId: 's-1', text: '你好' }), res);
  assert.notEqual(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.ok, false);
  assert.match(String(body.error), /上游挂了/);
});

test('ctx.get 无 apiProxy 时退回 ctx.apiProxy', async () => {
  const calls = [];
  const { ctx, apiProxy } = okCtx(calls);
  const fallbackCtx = { get: () => null, apiProxy };
  const send = createNativeSend({ ctx: fallbackCtx });
  const res = fakeRes();
  await send.handleRequest(fakeReq('POST', { sessionId: 's-1', text: '你好' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(calls.length, 1);
});

test('中文字符跨 TCP 分片拼回原样，不出现乱码', async () => {
  // "中文" 的 UTF-8 是 6 字节。故意在第一个汉字中间切开，验证累积按字节而非按 chunk 转字符串。
  const calls = [];
  const { ctx } = okCtx(calls);
  const send = createNativeSend({ ctx });
  const body = Buffer.from(JSON.stringify({ sessionId: 's-1', text: '中文测试' }), 'utf8');
  // 动态定位第一个汉字「中」的 UTF-8 首字节，再切在它第二字节之后，保证跨分片。
  const zhFirst = Buffer.from('中', 'utf8');
  const zhAt = body.indexOf(zhFirst);
  assert.ok(zhAt > 0, '测试夹具里必须有汉字');
  const cut = zhAt + 1; // 把「中」的 3 字节拆成 1 + 2 两个分片
  const req = {
    method: 'POST',
    url: NATIVE_SEND_PATH,
    async *[Symbol.asyncIterator]() {
      yield body.subarray(0, cut);
      yield body.subarray(cut);
    },
  };
  const res = fakeRes();
  await send.handleRequest(req, res);
  assert.equal(res.statusCode, 200, '分片 body 应正常解析');
  assert.equal(calls[0][0].payload.content[0].text, '中文测试', '跨分片中文不能变乱码');
});

test('body 超过 1 MB 回 413 ok:false，且不调 prompt', async () => {
  const calls = [];
  const { ctx } = okCtx(calls);
  const send = createNativeSend({ ctx });
  const res = fakeRes();
  await send.handleRequest(fakeReq('POST', 'x'.repeat(1024 * 1024 + 1)), res);
  assert.equal(res.statusCode, 413);
  assert.equal(JSON.parse(res.body).ok, false);
  assert.equal(calls.length, 0);
});
