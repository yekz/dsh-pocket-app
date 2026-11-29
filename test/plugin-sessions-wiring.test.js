// 插件 apply() 里会话中枢的接线：session/event 与归档事件都要触发刷新，卸载时要停掉。
// 覆盖不到这里时，端点活着但抽屉永远不更新（快照只在首次请求生成），是静默失效。
// 用 internals.sessions 注入假中枢：只验接线，不碰宿主。

import test from 'node:test';
import assert from 'node:assert/strict';

import { apply } from '../lib/index.js';

function fakeCtx() {
  const handlers = new Map();
  const disposeFns = [];
  const offCalls = [];
  return {
    handlers,
    disposeFns,
    offCalls,
    ctx: {
      logger: () => ({ error() {}, info() {}, warn() {} }),
      webServer: { port: 3080 },
      on(name, fn) {
        handlers.set(name, fn);
        return () => offCalls.push(name);
      },
      effect(fn) { disposeFns.push(fn); },
    },
  };
}

async function runApply() {
  const { ctx, handlers, disposeFns, offCalls } = fakeCtx();
  const state = { touches: 0, stopped: 0, requests: [], busStopped: 0 };
  const syncBus = {
    request(event) { state.requests.push(event); return true; },
    stop() { state.busStopped += 1; },
  };
  const sessions = {
    handleRequest() {},
    snapshot: async () => ({ workspaces: [] }),
    touch() { state.touches += 1; },
    stop() { state.stopped += 1; },
  };
  const notify = { onSessionEvent() {}, handleRequest() {}, dispose() {} };
  const service = {
    startProxy: async () => ({ port: 3081 }),
    dispose: async () => {},
    status: async () => ({}),
    startTunnel: async () => 'https://x.trycloudflare.com',
    stopTunnel: () => {},
  };
  apply(ctx, {}, {
    service,
    sessions,
    syncBus,
    notify,
    runUpdate: { currentVersion: () => '1.0.20', loadedVersion: () => '1.0.20', perform: async () => ({ ok: true }) },
    restart: () => ({ helperPid: 1, logOut: '', logErr: '' }),
    restartNotice: async () => null,
  });
  // 等 startProxy 的 then 落地，避免未处理的 promise 影响后续断言
  await new Promise((r) => setTimeout(r, 10));
  return { state, handlers, disposeFns, offCalls, sessions };
}

test('session/event 触发抽屉快照刷新', async () => {
  const { state, handlers } = await runApply();
  assert.ok(handlers.has('session/event'), '必须订阅 session/event');
  handlers.get('session/event')({ id: 'session-1' }, { type: 'turn-end' });
  assert.equal(state.requests.filter((e) => e.kind === 'sessions').length, 1);
  assert.equal(state.requests.filter((e) => e.kind === 'artifacts').length, 1);
  assert.equal(state.requests.filter((e) => e.kind === 'live').length, 1);
});

test('归档与取消归档事件都触发刷新', async () => {
  const { state, handlers } = await runApply();
  assert.ok(handlers.has('workspace/session-archived'), '必须订阅归档事件');
  assert.ok(handlers.has('workspace/session-unarchiving'), '必须订阅取消归档事件');
  handlers.get('workspace/session-archived')('session-1');
  handlers.get('workspace/session-unarchiving')('session-2');
  assert.equal(state.requests.filter((e) => e.kind === 'sessions').length, 2);
});

test('卸载时停掉中枢并退订所有宿主事件', async () => {
  const { state, disposeFns, offCalls } = await runApply();
  assert.equal(disposeFns.length, 1, 'apply 用 ctx.effect 注册一次清理');
  // cordis 的 effect 语义：注册的是「取 disposer 的工厂」，宿主卸载时才调它拿到真正的清理函数。
  const cleanup = disposeFns[0]();
  assert.equal(typeof cleanup, 'function', 'effect 返回的才是清理函数');
  await cleanup();
  assert.equal(state.stopped, 1, 'dispose 必须停掉中枢的定时器与 SSE 连接');
  assert.equal(state.busStopped, 1, 'dispose 必须停掉同步总线的队列');
  for (const name of ['session/event', 'workspace/session-archived', 'workspace/session-unarchiving']) {
    assert.ok(offCalls.includes(name), `必须退订 ${name}`);
  }
});

test('宿主不派发 workspace 事件时不抛错（降级靠 30s 兜底）', async () => {
  const { ctx, disposeFns } = fakeCtx();
  ctx.on = (name) => {
    if (name.startsWith('workspace/')) throw new Error('unknown event');
    return () => {};
  };
  const sessions = { handleRequest() {}, touch() {}, stop() {}, snapshot: async () => ({}) };
  const service = { startProxy: async () => ({}), dispose: async () => {}, status: async () => ({}), startTunnel: async () => '', stopTunnel: () => {} };
  assert.doesNotThrow(() => {
    apply(ctx, {}, {
      service, sessions, notify: { onSessionEvent() {}, handleRequest() {}, dispose() {} },
      runUpdate: { currentVersion: () => '1.0.20', loadedVersion: () => '1.0.20', perform: async () => ({ ok: true }) },
      restart: () => ({ helperPid: 1, logOut: '', logErr: '' }),
      restartNotice: async () => null,
    });
  });
  await new Promise((r) => setTimeout(r, 10));
  await disposeFns[0]()();
});
