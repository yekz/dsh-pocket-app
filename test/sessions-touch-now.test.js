// 新建会话要立刻让抽屉拿到新行：会话中枢必须提供不等 debounce 的即时广播。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionsHub } from '../lib/sessions.mjs';

function subscriber() {
  const writes = [];
  const req = { on() {} };
  const res = {
    on() {},
    writeHead() {},
    write(text) { writes.push(text); },
  };
  return { writes, req, res };
}

function hubWith() {
  return createSessionsHub({
    listSummaries: async () => [],
    listWorkspaces: async () => [],
    refreshDebounceMs: 10000,
    pollMs: 10000,
  });
}

test('touchNow 当场发出 signal，不等合并窗口', async () => {
  const hub = hubWith();
  const client = subscriber();
  await hub.handleStream(client.req, client.res);
  const before = client.writes.length;
  await hub.touchNow();
  const fresh = client.writes.slice(before);
  assert.ok(fresh.some((w) => w.startsWith('event: signal')), '即时广播必须让订阅者立刻重拉');
  hub.stop();
});

test('touchNow 在还没有订阅者时也不报错', async () => {
  const hub = hubWith();
  await hub.touchNow();
  assert.equal(hub.subscriberCount, 0);
  hub.stop();
});
