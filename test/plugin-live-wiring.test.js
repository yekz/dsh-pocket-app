// 插件 apply() 里底栏计数的接线：中枢建出来、传给服务、会话有事件就失效缓存、卸载时停掉。
// 覆盖不到这里时端点活着但数字永远停在第一次轮询（缓存不失效），是静默失效。
// 用 internals.live 注入假中枢：只验接线，不碰宿主。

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
  const state = { touches: 0, stopped: 0, requests: [] };
  const syncBus = { request(event) { state.requests.push(event); return true; }, stop() {} };
  const live = {
    handleRequest() {},
    snapshot: async () => ({}),
    touch() { state.touches += 1; },
    stop() { state.stopped += 1; },
  };
  const service = {
    startProxy: async () => ({ port: 3081 }),
    dispose: async () => {},
    status: async () => ({}),
    startTunnel: async () => 'https://x.trycloudflare.com',
    stopTunnel: () => {},
  };
  apply(ctx, {}, {
    service,
    live,
    syncBus,
    sessions: { handleRequest() {}, snapshot: async () => ({ workspaces: [] }), touch() {}, stop() {} },
    notify: { onSessionEvent() {}, handleRequest() {}, dispose() {} },
    runUpdate: { currentVersion: () => '1.0.20', loadedVersion: () => '1.0.20', perform: async () => ({ ok: true }) },
    restart: () => ({ helperPid: 1, logOut: '', logErr: '' }),
    restartNotice: async () => null,
  });
  await new Promise((r) => setTimeout(r, 10));
  return { state, handlers, disposeFns, offCalls };
}

test('任何 session/event 都让计数缓存失效（子代理进度在子会话里）', async () => {
  const { state, handlers } = await runApply();
  handlers.get('session/event')({ id: 'child-1' }, { type: 'subagent/catalog' });
  assert.equal(state.requests.filter((e) => e.kind === 'live').length, 1, '子会话事件也要经总线清计数缓存');
});

test('卸载时停掉计数中枢', async () => {
  const { state, disposeFns } = await runApply();
  const cleanup = disposeFns[0]();
  await cleanup();
  assert.equal(state.stopped, 1);
});
