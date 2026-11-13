// 宿主上下文 → 中枢取数函数的适配层。
// 这层直接对着 dsh 的私有服务（sessionController / workspaceRegistry），
// 所以每个降级分支都要有断言：老宿主不能把抽屉端点打成 500。

import test from 'node:test';
import assert from 'node:assert/strict';

import { hostSessionsSource } from '../lib/sessions.mjs';

test('宿主没有会话服务时返回空列表，不抛错', async () => {
  const src = hostSessionsSource({});
  assert.deepEqual(await src.listSummaries(new AbortController().signal), []);
  assert.deepEqual(src.archivedIds(), []);
  assert.deepEqual(src.pinnedIds(), []);
  assert.deepEqual(await src.listWorkspaces(), []);
});

test('会话列表原样取 items，并把取消信号透传给宿主', async () => {
  const seen = [];
  const src = hostSessionsSource({
    sessionController: {
      list: async (req, signal) => {
        seen.push([req, signal]);
        return { items: [{ sessionId: 'session-1' }, { sessionId: 'session-2' }] };
      },
    },
  });
  const signal = new AbortController().signal;
  const items = await src.listSummaries(signal);
  assert.equal(items.length, 2);
  assert.deepEqual(seen[0][0], {}, '列表请求是空对象（分页游标缺省）');
  assert.equal(seen[0][1], signal, '信号要透传，否则代理关连接时宿主还在扫冷日志');
});

test('宿主返回的形状不对时退化成空列表', async () => {
  const src = hostSessionsSource({ sessionController: { list: async () => null } });
  assert.deepEqual(await src.listSummaries(new AbortController().signal), []);
});

test('工作区：id/标题/路径按注册表顺序，status 只区分 missing-dir', async () => {
  const src = hostSessionsSource({
    workspaceRegistry: {
      list: () => [
        { id: 'w1', title: 'Dash', path: '/p/dash', status: async () => 'ok' },
        { id: 'w2', title: 'Gone', path: '/p/gone', status: async () => 'missing-dir' },
        { id: 'w3', title: 'NoStatus', path: '/p/no', status: async () => 'wat' },
        { id: 'w4', title: 'NoFn', path: '/p/nofn' },
      ],
    },
  });
  const workspaces = await src.listWorkspaces();
  assert.deepEqual(workspaces.map((w) => w.id), ['w1', 'w2', 'w3', 'w4']);
  assert.deepEqual(workspaces.map((w) => w.status), ['ok', 'missing-dir', 'ok', 'ok']);
  assert.equal(workspaces[0].path, '/p/dash');
});

test('归档与置顶集合直接读注册表（只读，不写）', () => {
  const archived = new Set(['s-old']);
  const pinned = new Set(['s-pin']);
  const src = hostSessionsSource({ workspaceRegistry: { archivedSessionIds: archived, pinnedSessionIds: pinned } });
  assert.equal(src.archivedIds(), archived);
  assert.equal(src.pinnedIds(), pinned);
});
