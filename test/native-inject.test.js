// 原生端点的宿主取数容错：cordis ctx 对未 inject 的属性会抛
// `cannot get property "X" without inject`（PITFALLS §5.18，2026-11-21 Node 端复发），
// `?? ctx[name]` 兜底来不及执行——异常冒泡到 proxy 请求处理器后，
// 宿主把它判成 fatal load failure，直接杀掉 dsh web 进程。
// 三个原生端点（history / send / cancel）同款写法，必须一起钉住。

import test from 'node:test';
import assert from 'node:assert/strict';

import { createNativeHistory, NATIVE_HISTORY_PATH } from '../lib/native/history.mjs';
import { createNativeSend, NATIVE_SEND_PATH } from '../lib/native/send.mjs';
import { createNativeCancel, NATIVE_CANCEL_PATH } from '../lib/native/cancel.mjs';

function fakeRes() {
  return {
    statusCode: null,
    body: null,
    writeHead(status) { this.statusCode = status; },
    end(body) { this.body = body ?? ''; },
  };
}

function fakeReq(method, url, body) {
  const text = body === undefined ? '' : (typeof body === 'string' ? body : JSON.stringify(body));
  return { method, url, async *[Symbol.asyncIterator]() { yield text; } };
}

/**
 * 模拟真实 cordis ctx 的形状：它是一层 Proxy，对**任何**未列入 inject 清单的
 * 属性——无论走 ctx.get(name) 还是 ctx[name]——都抛 inject 错。
 * 这正是 2026-11-20T17-54 那次崩溃漏掉的形状：最初版假 ctx 只在 get() 上抛，
 * 属性访问能返回 undefined，于是 service.mjs 的回退那行成了漏网之鱼。
 */
function cordisLikeCtx() {
  return new Proxy({}, {
    get(_target, prop) {
      if (prop === 'get') {
        return (name) => { throw new Error(`cannot get property "${name}" without inject`); };
      }
      throw new Error(`cannot get property "${String(prop)}" without inject`);
    },
  });
}

/** 非 cordis 的普通 ctx：get 抛错，但宿主直接挂了 apiProxy 属性（回退逻辑本身仍要成立）。 */
function injectThrowingPlainCtx(extra = {}) {
  return {
    get(name) { throw new Error(`cannot get property "${name}" without inject`); },
    ...extra,
  };
}

test('原生历史：cordis Proxy 双路抛 inject 错时回 200 + ok:false，不把异常冒泡也不伪装空会话', async () => {
  const handler = createNativeHistory({ ctx: cordisLikeCtx() });
  const res = fakeRes();
  await handler.handleRequest(fakeReq('GET', `${NATIVE_HISTORY_PATH}?sessionId=s1`), res);
  assert.equal(res.statusCode, 200, '取不到宿主服务不能抛异常杀掉宿主进程');
  assert.deepEqual(JSON.parse(res.body), { ok: false, turns: [], total: 0, nextBefore: 0, images: [] }, '失败要报 ok:false，让原生端回滚并重试');
});

test('原生发消息：cordis Proxy 双路抛 inject 错时回 503，不把异常冒泡', async () => {
  const handler = createNativeSend({ ctx: cordisLikeCtx() });
  const res = fakeRes();
  await handler.handleRequest(fakeReq('POST', NATIVE_SEND_PATH, { sessionId: 's1', text: 'hi' }), res);
  assert.equal(res.statusCode, 503, '取不到 prompt 服务应回服务不可用，而不是让宿主崩掉');
});

test('原生停止：cordis Proxy 双路抛 inject 错时回 503，不把异常冒泡', async () => {
  const handler = createNativeCancel({ ctx: cordisLikeCtx() });
  const res = fakeRes();
  await handler.handleRequest(fakeReq('POST', NATIVE_CANCEL_PATH, { sessionId: 's1' }), res);
  assert.equal(res.statusCode, 503, '取不到 cancel 服务应回服务不可用，而不是让宿主崩掉');
});

test('ctx.get 抛错但宿主直接挂了 apiProxy 属性时，仍能取到服务', async () => {
  const calls = [];
  const apiProxy = {
    sessions: {
      history(_rpc, _payload, _signal) {
        calls.push('history');
        return Promise.resolve({ result: { ok: true, value: { events: [] } } });
      },
    },
  };
  const ctx = injectThrowingPlainCtx({ apiProxy });
  const handler = createNativeHistory({ ctx });
  const res = fakeRes();
  await handler.handleRequest(fakeReq('GET', `${NATIVE_HISTORY_PATH}?sessionId=s1`), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls, ['history'], 'get 抛错后应退回属性访问，仍能调到宿主服务');
});
test('原生停止：无 apiProxy 时回退 typertGateway，args 带一层 request', async () => {
  // 宿主 0.2.x 删掉了 apiProxy（宿主 RPC 全走网关），只认 apiProxy 会恒 503 cancel-unavailable。
  const invokes = [];
  const gateway = {
    invoke(request) {
      invokes.push(request);
      return Promise.resolve({ result: { ok: true, value: null } });
    },
  };
  const ctx = { get: (name) => (name === 'typertGateway' ? gateway : null) };
  const handler = createNativeCancel({ ctx });
  const res = fakeRes();
  await handler.handleRequest(fakeReq('POST', NATIVE_CANCEL_PATH, { sessionId: 's1' }), res);
  assert.equal(res.statusCode, 200, '网关回退成功应回 200');
  assert.equal(invokes.length, 1, '网关应被调用一次');
  assert.equal(invokes[0].namespace, 'session');
  assert.equal(invokes[0].method, 'cancel');
  assert.deepEqual(invokes[0].args, { request: { sessionId: 's1' } }, '取消的 args 必须是 {request:{sessionId}}');
});

test('原生停止：网关回 result.ok === false 时回 502，不谎报成功', async () => {
  const gateway = {
    invoke() {
      return Promise.resolve({ result: { ok: false, error: { code: 'not-running', message: '没有在跑的任务' } } });
    },
  };
  const ctx = { get: (name) => (name === 'typertGateway' ? gateway : null) };
  const handler = createNativeCancel({ ctx });
  const res = fakeRes();
  await handler.handleRequest(fakeReq('POST', NATIVE_CANCEL_PATH, { sessionId: 's1' }), res);
  assert.equal(res.statusCode, 502);
  assert.equal(JSON.parse(res.body).ok, false);
  assert.match(String(JSON.parse(res.body).error), /not-running|没有在跑/);
});

test('原生历史：上游成功但无事件时仍回 ok:true 空轮次，与取数失败可区分', async () => {
  const ctx = injectThrowingPlainCtx({
    apiProxy: {
      sessions: {
        history() {
          return Promise.resolve({ result: { ok: true, value: { events: [] } } });
        },
      },
    },
  });
  const handler = createNativeHistory({ ctx });
  const res = fakeRes();
  await handler.handleRequest(fakeReq('GET', `${NATIVE_HISTORY_PATH}?sessionId=s1`), res);
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).ok, true, '真的没有历史必须回 ok:true，不能被失败口径误伤');
});
