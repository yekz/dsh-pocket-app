// 原生排队消息端点：先把验收用例写成红的（铁律 2），再实现 lib/native/queue.mjs。
// 读走宿主 session/state，改走 session/updateQueue，图片走 session/attachment。

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  NATIVE_QUEUE_PATH,
  MAX_BODY_BYTES,
  foldQueueState,
  normalizeAction,
  isConvergedError,
  createNativeQueue,
} from '../lib/native/queue.mjs';

function fakeRes() {
  return {
    statusCode: null,
    headers: null,
    body: null,
    writeHead(status, headers) { this.statusCode = status; this.headers = headers; },
    end(body) { this.body = body ?? ''; },
  };
}

function fakeReq(method, body, url = NATIVE_QUEUE_PATH) {
  const text = body === undefined ? '' : (typeof body === 'string' ? body : JSON.stringify(body));
  return { method, url, async *[Symbol.asyncIterator]() { yield text; } };
}

/** 假网关：invoke 收到 {namespace, method, args}，按 method 表回信封。 */
function fakeCtx(handlers, calls) {
  const gateway = {
    invoke(req) {
      calls?.push(req);
      const fn = handlers[req.method];
      if (!fn) return Promise.reject(new Error('unexpected method ' + req.method));
      return Promise.resolve(fn(req.args));
    },
  };
  return { ctx: { get: (name) => (name === 'typertGateway' ? gateway : null) } };
}

function stateValue(items, running = true) {
  return { cursor: 1, active: true, running, queue: items, pendingInput: [] };
}

function ok(value) { return { result: { ok: true, value } }; }
function fail(code, message = 'failed') { return { result: { ok: false, error: { code, message } } }; }

test('原生排队消息路径是 /__dsh-pocket/native/queue', () => {
  assert.equal(NATIVE_QUEUE_PATH, '/__dsh-pocket/native/queue');
  assert.ok(MAX_BODY_BYTES > 0 && MAX_BODY_BYTES <= 64 * 1024, 'body 上限要小且非空');
});

test('foldQueueState 只留 placement=queued，文本拼接、附件带着 ref', () => {
  const state = stateValue([
    { id: 'm1', placement: 'queued', content: [{ type: 'text', text: '表格还是' }, { type: 'text', text: '没有渲染' }] },
    { id: 'm2', placement: 'queued', content: [
      { type: 'image', attachment: { attachmentId: 'img-1', mediaType: 'image/png', bytes: 10, width: 2, height: 2, name: 'shot.png' } },
      { type: 'text', text: '测试带图片的' },
    ] },
    { id: 's1', placement: 'steering', content: [{ type: 'text', text: '插话中的' }] },
    { id: 'c1', placement: 'context', content: [{ type: 'text', text: '上下文' }] },
  ], false);
  const folded = foldQueueState(state);
  assert.equal(folded.running, false, 'running 原样带出，决定插话键可不可用');
  assert.deepEqual(folded.items.map((x) => x.id), ['m1', 'm2'], '只留 queued');
  assert.equal(folded.items[0].text, '表格还是没有渲染', '多段文本要拼接');
  assert.deepEqual(folded.items[0].images, []);
  assert.equal(folded.items[1].text, '测试带图片的');
  assert.equal(folded.items[1].images.length, 1);
  assert.equal(folded.items[1].images[0].attachmentId, 'img-1');
  assert.equal(folded.items[1].images[0].mediaType, 'image/png');
});

test('foldQueueState 遇到 null / 老宿主没有 queue 时回空，不抛', () => {
  assert.deepEqual(foldQueueState(null), { running: false, items: [] });
  assert.deepEqual(foldQueueState({ running: true }), { running: true, items: [] });
  assert.deepEqual(foldQueueState(stateValue(null)), { running: true, items: [] });
});

test('normalizeAction 接受三种 action，拒空编辑与非文本块', () => {
  assert.deepEqual(normalizeAction({ kind: 'remove' }), { kind: 'remove' });
  assert.deepEqual(normalizeAction({ kind: 'steer' }), { kind: 'steer' });
  assert.deepEqual(
    normalizeAction({ kind: 'edit', text: ' 新文本 ' }),
    { kind: 'edit', content: [{ type: 'text', text: ' 新文本 ' }] },
  );
  for (const bad of [null, {}, { kind: 'other' }, { kind: 'edit' }, { kind: 'edit', text: '  ' }]) {
    assert.equal(normalizeAction(bad), null, '非法 action 应回 null');
  }
});

test('isConvergedError 只认宿主两个收敛错误码', () => {
  const err = (code) => Object.assign(new Error('x'), { code });
  assert.equal(isConvergedError(err('session/queue-item-not-found')), true);
  assert.equal(isConvergedError(err('session/steer-unavailable')), true);
  assert.equal(isConvergedError(err('session/agent-busy')), false);
  assert.equal(isConvergedError(new Error('x')), false);
});

test('GET 读 session/state；每张附件走 session/attachment 出 data URL', async () => {
  const calls = [];
  const { ctx } = fakeCtx({
    state: (args) => {
      assert.deepEqual(args, { request: { sessionId: 's-1' } });
      return ok(stateValue([
        { id: 'm1', placement: 'queued', content: [{ type: 'text', text: '测试带图片的' },
          { type: 'image', attachment: { attachmentId: 'img-1', mediaType: 'image/png', bytes: 3, width: 1, height: 1 } }] },
      ]));
    },
    attachment: (args) => {
      assert.deepEqual(args, { request: { sessionId: 's-1', attachment: { attachmentId: 'img-1', mediaType: 'image/png', bytes: 3, width: 1, height: 1 } } });
      return ok({ data: 'QUJD' });
    },
  }, calls);
  const res = fakeRes();
  await createNativeQueue({ ctx }).handleRequest(fakeReq('GET', undefined, NATIVE_QUEUE_PATH + '?sessionId=s-1'), res);

  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.ok, true);
  assert.equal(body.running, true);
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].text, '测试带图片的');
  assert.equal(body.items[0].images[0].dataUrl, 'data:image/png;base64,QUJD', '真缩略图应是带 mediaType 的 data URL');
  assert.deepEqual(calls.map((c) => c.method), ['state', 'attachment']);
  assert.deepEqual(calls.map((c) => c.namespace), ['session', 'session']);
});

test('GET 附件读取失败时留 dataUrl=null，不影响其余队列项', async () => {
  const { ctx } = fakeCtx({
    state: () => ok(stateValue([
      { id: 'm1', placement: 'queued', content: [{ type: 'image', attachment: { attachmentId: 'bad', mediaType: 'image/jpeg', bytes: 1, width: 1, height: 1 } }] },
      { id: 'm2', placement: 'queued', content: [{ type: 'text', text: '好的' }] },
    ])),
    attachment: () => fail('session/attachment-invalid'),
  });
  const res = fakeRes();
  await createNativeQueue({ ctx }).handleRequest(fakeReq('GET', undefined, NATIVE_QUEUE_PATH + '?sessionId=s-1'), res);
  const body = JSON.parse(res.body);
  assert.equal(res.statusCode, 200);
  assert.equal(body.items.length, 2);
  assert.equal(body.items[0].images[0].dataUrl, null);
  assert.equal(body.items[0].images[0].attachmentId, 'bad', '失败也保留 id 便于下次重试');
  assert.equal(body.items[1].text, '好的');
});

test('POST edit / remove / steer 都转 session/updateQueue，参数形状严格', async () => {
  for (const [action, expected] of [
    [{ kind: 'edit', text: '新文本' }, { kind: 'edit', content: [{ type: 'text', text: '新文本' }] }],
    [{ kind: 'remove' }, { kind: 'remove' }],
    [{ kind: 'steer' }, { kind: 'steer' }],
  ]) {
    const calls = [];
    const { ctx } = fakeCtx({ updateQueue: () => ok({ accepted: true }) }, calls);
    const res = fakeRes();
    await createNativeQueue({ ctx }).handleRequest(fakeReq('POST', { sessionId: 's-1', itemId: 'm1', action }), res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(JSON.parse(res.body), { ok: true }, action.kind + ' 应回 ok');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].namespace, 'session');
    assert.equal(calls[0].method, 'updateQueue');
    assert.deepEqual(calls[0].args, { request: { sessionId: 's-1', itemId: 'm1', action: expected } });
  }
});

test('POST 收敛错误码按成功回 ok，其它错误回 502', async () => {
  for (const code of ['session/queue-item-not-found', 'session/steer-unavailable']) {
    const { ctx } = fakeCtx({ updateQueue: () => fail(code) });
    const res = fakeRes();
    await createNativeQueue({ ctx }).handleRequest(fakeReq('POST', { sessionId: 's-1', itemId: 'm1', action: { kind: 'steer' } }), res);
    assert.equal(res.statusCode, 200, code + ' 应收敛');
    assert.deepEqual(JSON.parse(res.body), { ok: true });
  }
  const { ctx } = fakeCtx({ updateQueue: () => fail('session/agent-busy') });
  const res = fakeRes();
  await createNativeQueue({ ctx }).handleRequest(fakeReq('POST', { sessionId: 's-1', itemId: 'm1', action: { kind: 'remove' } }), res);
  assert.equal(res.statusCode, 502);
  assert.equal(JSON.parse(res.body).ok, false);
});

test('GET 缺 sessionId / POST 字段非法回 400，且不打宿主', async () => {
  const calls = [];
  const { ctx } = fakeCtx({ state: () => ok(stateValue([])), updateQueue: () => ok({ accepted: true }) }, calls);
  const queue = createNativeQueue({ ctx });
  for (const [method, body, url] of [
    ['GET', undefined, NATIVE_QUEUE_PATH],
    ['GET', undefined, NATIVE_QUEUE_PATH + '?sessionId='],
    ['POST', { sessionId: 's-1', itemId: 'm1', action: { kind: 'edit', text: ' ' } }, NATIVE_QUEUE_PATH],
    ['POST', { sessionId: 's-1', action: { kind: 'remove' } }, NATIVE_QUEUE_PATH],
    ['POST', '{not json', NATIVE_QUEUE_PATH],
  ]) {
    const res = fakeRes();
    await queue.handleRequest(fakeReq(method, body, url), res);
    assert.equal(res.statusCode, 400, method + ' ' + String(body) + ' 应回 400');
    assert.equal(JSON.parse(res.body).ok, false);
  }
  assert.equal(calls.length, 0);
});

test('POST 带 ?token= 照常处理：LineRelay 会补 token，不能当成错路径', async () => {
  const calls = [];
  const { ctx } = fakeCtx({ updateQueue: () => ok({ accepted: true }) }, calls);
  const queue = createNativeQueue({ ctx });
  const res = fakeRes();
  await queue.handleRequest(
    fakeReq('POST', { sessionId: 's-1', itemId: 'm1', action: { kind: 'remove' } }, NATIVE_QUEUE_PATH + '?token=abc'),
    res,
  );
  assert.equal(res.statusCode, 200, '带 ?token= 的 POST 必须被接受');
  assert.deepEqual(JSON.parse(res.body), { ok: true });
  assert.equal(calls.length, 1, '要真的转到宿主');
});

test('错路径 / 错方法回 404 或 405，不打宿主', async () => {
  const calls = [];
  const { ctx } = fakeCtx({}, calls);
  const queue = createNativeQueue({ ctx });
  for (const [method, url] of [
    ['GET', '/__dsh-pocket/native/other'],
    ['POST', '/__dsh-pocket/native/other?token=abc'],
    ['PUT', NATIVE_QUEUE_PATH],
  ]) {
    const res = fakeRes();
    await queue.handleRequest(fakeReq(method, { sessionId: 's-1' }, url), res);
    assert.ok([404, 405].includes(res.statusCode), method + ' ' + url);
  }
  assert.equal(calls.length, 0);
});
