// 原生发消息端点：只服务 Android 原生模式；先把验收用例写成红的（铁律 2），再实现 lib/native/send.mjs。
// 参照 test/native-proxy-mount.test.js 的写法：真实请求打到 handler 上，不靠源码文本匹配端点行为。

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BUSY_ENTER_PACKAGE,
  MAX_BODY_BYTES,
  MAX_IMAGE_BASE64_CHARS,
  MAX_IMAGES,
  NATIVE_SEND_PATH,
  createNativeSend,
  readBusyEnter,
  resolveSendMode,
} from '../lib/native/send.mjs';

/** 造一个宿主 config 服务：按包名给出 ui-conversation.busyEnter 的实时值。 */
function configCtx(snapshot) {
  return {
    get(key) {
      if (key !== 'config') return null;
      return {
        resolveConfigByPackage(packageName) {
          if (packageName !== BUSY_ENTER_PACKAGE) return null;
          return { busyEnter: { getSnapshot: () => ({ value: snapshot }) } };
        },
      };
    },
  };
}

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
  const body = JSON.parse(res.body);
  assert.equal(body.ok, true, '成功应回 ok:true');
  assert.match(body.requestId, /^native-send-/, '没带 requestId 时端点也应生成一个，供客户端对帧');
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

test('body 超过上限回 413 ok:false，且不调 prompt', async () => {
  const calls = [];
  const { ctx } = okCtx(calls);
  const send = createNativeSend({ ctx });
  const res = fakeRes();
  await send.handleRequest(fakeReq('POST', 'x'.repeat(MAX_BODY_BYTES + 1)), res);
  assert.equal(res.statusCode, 413);
  assert.equal(JSON.parse(res.body).ok, false);
  assert.equal(calls.length, 0);
});
test('无 apiProxy 时回退 typertGateway：namespace/method/request 形状正确并回 200', async () => {
  // 桌面宿主 0.2.x 删掉了 apiProxy 服务（宿主 RPC 全走网关），只认 apiProxy 会恒 503。
  const invokes = [];
  const gateway = {
    invoke(request) {
      invokes.push(request);
      return Promise.resolve({ result: { ok: true, value: null } });
    },
  };
  const ctx = { get: (key) => (key === 'typertGateway' ? gateway : null) };
  const send = createNativeSend({ ctx });
  const res = fakeRes();
  await send.handleRequest(fakeReq('POST', { sessionId: 's-1', text: '你好' }), res);

  assert.equal(res.statusCode, 200, '网关回退成功应回 200');
  assert.equal(JSON.parse(res.body).ok, true, '网关回退成功应回 ok:true');
  assert.equal(invokes.length, 1, '网关应被调用一次');
  const request = invokes[0];
  assert.equal(request.namespace, 'session');
  assert.equal(request.method, 'prompt');
  assert.deepEqual(request.args.request.content, [{ type: 'text', text: '你好' }]);
  assert.equal(request.args.request.sessionId, 's-1');
  assert.equal(request.args.request.mode, 'queue');
  assert.equal(request.args.request.requestId, `native-send-${request.args.request.requestId.split('native-send-')[1]}`, 'requestId 必须带 native-send- 前缀');
  assert.ok(request.signal && typeof request.signal.aborted === 'boolean', '网关调用必须带 AbortSignal');
});

test('网关回 result.ok === false 时回 502，不回 ok:true', async () => {
  const gateway = {
    invoke() {
      return Promise.resolve({ result: { ok: false, error: { code: 'busy', message: '会话忙' } } });
    },
  };
  const ctx = { get: (key) => (key === 'typertGateway' ? gateway : null) };
  const send = createNativeSend({ ctx });
  const res = fakeRes();
  await send.handleRequest(fakeReq('POST', { sessionId: 's-1', text: '你好' }), res);
  assert.equal(res.statusCode, 502, '宿主明确拒绝回 502');
  const body = JSON.parse(res.body);
  assert.equal(body.ok, false);
  assert.match(String(body.error), /busy|会话忙/);
});

test('既无 apiProxy 又无网关时回 503 prompt-unavailable', async () => {
  const ctx = { get: () => null };
  const send = createNativeSend({ ctx });
  const res = fakeRes();
  await send.handleRequest(fakeReq('POST', { sessionId: 's-1', text: '你好' }), res);
  assert.equal(res.statusCode, 503, '两代调用口都没有才回 503');
  assert.equal(JSON.parse(res.body).error, 'prompt-unavailable');
});
// 附件（图片）content part：宿主 session.prompt 只认内联 base64 的 image part，
// 所以原生端必须把 base64 原样塞进去，不能只给引用。
test('parts 里的图片转成宿主 image part，排在文本之前', async () => {
  const calls = [];
  const { ctx } = okCtx(calls);
  const send = createNativeSend({ ctx });
  const res = fakeRes();
  await send.handleRequest(fakeReq('POST', {
    sessionId: 's-1',
    text: '看这张图',
    parts: [{ type: 'image', mediaType: 'image/png', data: 'QUJD', name: 'a.png' }],
  }), res);

  assert.equal(res.statusCode, 200, '带图片应回 200');
  assert.deepEqual(calls[0][0].payload.content, [
    { type: 'image', mediaType: 'image/png', data: 'QUJD', name: 'a.png' },
    { type: 'text', text: '看这张图' },
  ]);
});

test('data URL 形式的图片剥掉前缀再交给宿主', async () => {
  const calls = [];
  const { ctx } = okCtx(calls);
  const send = createNativeSend({ ctx });
  const res = fakeRes();
  await send.handleRequest(fakeReq('POST', {
    sessionId: 's-1',
    text: '',
    parts: [{ type: 'image', data: 'data:image/jpeg;base64,QUJD' }],
  }), res);

  assert.equal(res.statusCode, 200, '只有附件没有文字也应能发');
  const content = calls[0][0].payload.content;
  assert.equal(content.length, 1, '没有文字时不塞空 text part');
  assert.equal(content[0].type, 'image');
  assert.equal(content[0].data, 'QUJD', 'base64 前缀必须剥掉');
  assert.equal(content[0].mediaType, 'image/jpeg', '前缀里的 mediaType 应被采用');
});

test('非法 part 被丢弃，全非法且无文字回 400', async () => {
  const calls = [];
  const { ctx } = okCtx(calls);
  const send = createNativeSend({ ctx });

  const ok = fakeRes();
  await send.handleRequest(fakeReq('POST', {
    sessionId: 's-1',
    text: '文字在',
    parts: [{ type: 'image' }, { type: 'text', text: '不该出现' }, null],
  }), ok);
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(calls[0][0].payload.content, [{ type: 'text', text: '文字在' }], '缺 data 的 part 与非 image 类型都不该进 content');

  const bad = fakeRes();
  await send.handleRequest(fakeReq('POST', {
    sessionId: 's-1',
    text: '   ',
    parts: [{ type: 'image', data: '' }],
  }), bad);
  assert.equal(bad.statusCode, 400, '没有文字也没有合法图片应回 400');
  assert.equal(calls.length, 1, '校验失败不应再调 prompt');
});

test('单张图片超过上限回 413 并说明原因', async () => {
  const calls = [];
  const { ctx } = okCtx(calls);
  const send = createNativeSend({ ctx });
  const res = fakeRes();
  await send.handleRequest(fakeReq('POST', {
    sessionId: 's-1',
    text: '大图',
    parts: [{ type: 'image', data: 'A'.repeat(MAX_IMAGE_BASE64_CHARS + 1) }],
  }), res);

  assert.equal(res.statusCode, 413);
  assert.equal(JSON.parse(res.body).ok, false);
  assert.match(String(JSON.parse(res.body).error), /图片|image/i);
  assert.equal(calls.length, 0);
});

// 乐观上屏的精确去重：客户端分配 requestId，宿主把它写成 user/message 的 source.rpcId。
// 端点必须原样透传并回显，Kotlin 才能按 id 认领自己刚发的那条。
test('客户端 requestId 原样透传给 prompt 并回显在 200 响应里', async () => {
  const calls = [];
  const { ctx } = okCtx(calls);
  const send = createNativeSend({ ctx });
  const requestId = 'native-send-550e8400-e29b-41d4-a716-446655440000';
  const res = fakeRes();
  await send.handleRequest(fakeReq('POST', { sessionId: 's-1', text: '你好', requestId }), res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, requestId }, '回显客户端 id，Kotlin 可核对');
  assert.equal(calls[0][0].payload.requestId, requestId, 'prompt 必须带客户端 id，不能另造一个');
});

test('网关回退也透传客户端 requestId', async () => {
  const invokes = [];
  const gateway = { invoke(request) { invokes.push(request); return Promise.resolve({ result: { ok: true } }); } };
  const ctx = { get: (key) => (key === 'typertGateway' ? gateway : null) };
  const send = createNativeSend({ ctx });
  const requestId = 'native-send-client-1234';
  const res = fakeRes();
  await send.handleRequest(fakeReq('POST', { sessionId: 's-1', text: '你好', requestId }), res);

  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).requestId, requestId);
  assert.equal(invokes[0].args.request.requestId, requestId, '网关 prompt 也必须带客户端 id');
});

test('非法 requestId 回 400，不调 prompt', async () => {
  const calls = [];
  const { ctx } = okCtx(calls);
  const send = createNativeSend({ ctx });
  for (const requestId of ['', 'a b', '<script>', 'x'.repeat(129), 123]) {
    const res = fakeRes();
    await send.handleRequest(fakeReq('POST', { sessionId: 's-1', text: '你好', requestId }), res);
    assert.equal(res.statusCode, 400, `requestId=${String(requestId).slice(0, 20)} 应被拒`);
    assert.equal(JSON.parse(res.body).ok, false);
  }
  assert.equal(calls.length, 0, '非法 id 不能进宿主');
});

// 宿主 ui-conversation.busyEnter：运行中且偏好 steer 才插话，其余一律排队。
test('resolveSendMode 只在运行中且偏好 steer 时回 steer', () => {
  assert.equal(resolveSendMode('steer', true), 'steer');
  assert.equal(resolveSendMode('steer', false), 'queue');
  assert.equal(resolveSendMode('queue', true), 'queue');
  assert.equal(resolveSendMode('unknown', true), 'queue');
});

test('readBusyEnter 从宿主 config 服务读 ui-conversation.busyEnter', () => {
  assert.equal(BUSY_ENTER_PACKAGE, '@deepseek-ai/dsh-client-ui-conversation');
  assert.equal(readBusyEnter(configCtx('steer')), 'steer');
  assert.equal(readBusyEnter(configCtx('queue')), 'queue');
  assert.equal(readBusyEnter({ get: () => null }), 'queue', '宿主没有 config 服务时回默认 queue');
  assert.equal(readBusyEnter(configCtx('garbage')), 'queue', '未知取值回退 queue');
});

/** 造一个同时回答 session/state 与 session/prompt 的网关。 */
function stateGateway(running, promptResult = { result: { ok: true, value: null } }) {
  const invokes = [];
  return {
    invokes,
    invoke(request) {
      invokes.push(request);
      if (request.method === 'state') {
        return Promise.resolve({ result: { ok: true, value: { running } } });
      }
      return Promise.resolve(promptResult);
    },
  };
}

test('宿主偏好 steer 且会话运行时，网关 prompt 带 mode=steer', async () => {
  const gateway = stateGateway(true);
  const ctx = {
    get(key) {
      if (key === 'config') return configCtx('steer').get('config');
      if (key === 'typertGateway') return gateway;
      return null;
    },
  };
  const res = fakeRes();
  await createNativeSend({ ctx }).handleRequest(fakeReq('POST', { sessionId: 's-1', text: '插话' }), res);

  assert.equal(res.statusCode, 200);
  const prompt = gateway.invokes.find((r) => r.method === 'prompt');
  assert.equal(prompt.args.request.mode, 'steer', '偏好插话且会话在跑时应 steer');
});

test('宿主偏好 steer 但会话空闲时仍走 queue', async () => {
  const gateway = stateGateway(false);
  const ctx = {
    get(key) {
      if (key === 'config') return configCtx('steer').get('config');
      if (key === 'typertGateway') return gateway;
      return null;
    },
  };
  const res = fakeRes();
  await createNativeSend({ ctx }).handleRequest(fakeReq('POST', { sessionId: 's-1', text: '排队' }), res);

  assert.equal(res.statusCode, 200);
  const prompt = gateway.invokes.find((r) => r.method === 'prompt');
  assert.equal(prompt.args.request.mode, 'queue', '会话空闲时不插话');
});

test('apiProxy 路径也带宿主选定的 mode', async () => {
  const calls = [];
  const { ctx: proxyCtx, apiProxy } = okCtx(calls);
  const gateway = stateGateway(true);
  const ctx = {
    get(key) {
      if (key === 'config') return configCtx('steer').get('config');
      if (key === 'apiProxy') return apiProxy;
      if (key === 'typertGateway') return gateway;
      return null;
    },
  };
  assert.ok(proxyCtx);
  const res = fakeRes();
  await createNativeSend({ ctx }).handleRequest(fakeReq('POST', { sessionId: 's-1', text: '插话' }), res);

  assert.equal(res.statusCode, 200);
  assert.equal(calls[0][0].payload.mode, 'steer', 'apiProxy 也要收到 mode');
});

test('宿主拒绝 steer 时退回 queue 重发一次', async () => {
  const gateway = stateGateway(true);
  const originalInvoke = gateway.invoke;
  const sentModes = [];
  gateway.invoke = (request) => {
    if (request.method === 'state') return originalInvoke(request);
    sentModes.push(request.args.request.mode);
    if (sentModes.length === 1) return Promise.resolve({ result: { ok: false, error: { code: 'session/steer-unavailable' } } });
    return originalInvoke(request);
  };
  const ctx = {
    get(key) {
      if (key === 'config') return configCtx('steer').get('config');
      if (key === 'typertGateway') return gateway;
      return null;
    },
  };
  const res = fakeRes();
  await createNativeSend({ ctx }).handleRequest(fakeReq('POST', { sessionId: 's-1', text: '插话' }), res);

  assert.equal(res.statusCode, 200, 'steer 被拒后按 queue 重发应成功');
  assert.deepEqual(sentModes, ['steer', 'queue'], '先 steer 后 queue 共两次');
});
