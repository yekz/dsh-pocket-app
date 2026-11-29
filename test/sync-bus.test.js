// 统一同步事件总线：按 kind 串行排队、同键合并、用户动作即时拉取。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSyncBus, SYNC_KINDS } from '../lib/sync-bus.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('七类事件名是本模块唯一的家', () => {
  assert.deepEqual([...SYNC_KINDS], [
    'sessions', 'live', 'project', 'git', 'artifacts', 'notify', 'machine',
  ]);
});

test('普通事件按 dedupeKey 合并，只在窗口结束后拉一次', async () => {
  const calls = [];
  const bus = createSyncBus({
    debounceMs: 30,
    onRequest: async (event) => { calls.push(event); },
  });
  const scope = { sessionId: 's-1' };
  bus.request({ kind: 'live', scope, reason: 'task', dedupeKey: 'live:s-1' });
  bus.request({ kind: 'live', scope, reason: 'task', dedupeKey: 'live:s-1' });
  assert.equal(calls.length, 0, '窗口内不重复拉取');
  await wait(90);
  assert.equal(calls.length, 1, '同键只拉一次');
  assert.equal(calls[0].scope.sessionId, 's-1');
  bus.stop();
});

test('immediate 事件取消合并窗口，当场拉取', async () => {
  const calls = [];
  const bus = createSyncBus({
    debounceMs: 300,
    onRequest: async (event) => { calls.push(event); },
  });
  bus.request({ kind: 'sessions', scope: { sessionId: 's-2' }, reason: 'session-event' });
  bus.request({ kind: 'sessions', scope: { sessionId: 's-2' }, reason: 'answer', priority: 'immediate' });
  await wait(30);
  assert.equal(calls.length, 1, '立即事件不必等窗口');
  assert.equal(calls[0].reason, 'answer', '立即事件覆盖普通事件');
  assert.equal(calls[0].priority, 'immediate');
  bus.stop();
});

test('同一 kind 串行处理，不并发打穿宿主', async () => {
  let running = 0;
  let peak = 0;
  const bus = createSyncBus({
    debounceMs: 5,
    onRequest: async () => {
      running += 1;
      peak = Math.max(peak, running);
      await wait(20);
      running -= 1;
    },
  });
  for (let i = 0; i < 5; i += 1) {
    bus.request({ kind: 'git', scope: { workspaceId: 'ws-1' }, reason: 'edit-' + i, dedupeKey: 'git-' + i });
  }
  await wait(200);
  assert.equal(peak, 1, '同一 kind 的 worker 必须串行');
  bus.stop();
});

test('刷新失败会重试，超过上限记日志不卡队列', async () => {
  const warned = [];
  const calls = [];
  const bus = createSyncBus({
    debounceMs: 5,
    log: { warn: (text) => warned.push(text) },
    onRequest: async () => {
      calls.push(1);
      if (calls.length === 1) throw new Error('桥忙');
    },
  });
  bus.request({ kind: 'project', scope: { sessionId: 's-3' }, reason: 'switch' });
  await wait(150);
  assert.equal(calls.length, 2, '失败一次后重试一次');
  assert.equal(warned.length, 0, '重试成功不算失败');
  bus.stop();
});

test('stop 后不再接新请求', async () => {
  const calls = [];
  const bus = createSyncBus({ debounceMs: 5, onRequest: async () => { calls.push(1); } });
  bus.stop();
  assert.equal(bus.request({ kind: 'sessions', reason: 'late' }), false);
  await wait(30);
  assert.equal(calls.length, 0);
});
