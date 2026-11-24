// 宿主上下文 → 计数读取：对着 dsh 的私有服务（sessionQuery / agents），
// 每个降级分支都要有断言——老宿主读不到就让底栏不显示，不能把端点打成 500。

import test from 'node:test';
import assert from 'node:assert/strict';

import { hostLiveSource } from '../lib/live.mjs';

/** 造一个假 ctx：get(name) 只认挂上的服务，属性访问也支持（老宿主）。 */
function fakeCtx(services) {
  return {
    get: (name) => services[name],
    ...services,
  };
}

/** 造一次观察返回：values 是投影快照里的 values。 */
function observation(values, onDispose) {
  return {
    projections: { values },
    [Symbol.dispose]: onDispose,
  };
}

test('没有会话 id 时返回空计数，不碰宿主服务', async () => {
  let asked = 0;
  const src = hostLiveSource(fakeCtx({
    sessionQuery: { observeSession: async () => { asked += 1; } },
  }));
  const live = await src.readLive('');
  assert.equal(asked, 0);
  assert.equal(live.available, false);
  assert.equal(live.sessionId, null);
});

test('宿主没挂 sessionQuery 时降级为「读不到」，不抛错', async () => {
  const src = hostLiveSource(fakeCtx({}));
  const live = await src.readLive('session-1');
  assert.equal(live.available, false);
  assert.equal(live.sessionId, 'session-1');
  assert.equal(live.todos.total, 0);
});

test('读完整投影并释放观察租约', async () => {
  const asked = [];
  let disposed = 0;
  const src = hostLiveSource(fakeCtx({
    sessionQuery: {
      observeSession: async (id, options) => {
        asked.push([id, options]);
        return observation(
          {
            todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }],
            subagentCatalog: [{ id: 'child-1' }, { id: 'child-2' }],
          },
          () => { disposed += 1; },
        );
      },
    },
    agents: { get: (id) => ({ id, status: id === 'child-1' ? 'running' : 'idle' }) },
  }));
  const live = await src.readLive('session-1');
  assert.deepEqual(asked, [['session-1', { projectionMode: 'all' }]], '不读完整投影拿不到 todos');
  assert.equal(live.available, true);
  assert.deepEqual(
    { total: live.todos.total, pending: live.todos.pending, inProgress: live.todos.inProgress, completed: live.todos.completed },
    { total: 2, pending: 0, inProgress: 1, completed: 1 },
  );
  assert.deepEqual(live.todos.items.map((i) => i.status), ['completed', 'in_progress'], '浮窗任务卡要逐条明细');
  assert.deepEqual(
    { total: live.agents.total, running: live.agents.running },
    { total: 2, running: 1 },
  );
  assert.deepEqual(live.agents.members.map((m) => [m.id, m.running]), [['child-1', true], ['child-2', false]]);
  assert.equal(disposed, 1, '观察是租约，不释放会把冷会话钉在缓存里');
});

test('读投影抛错时也释放租约（finally）', async () => {
  let disposed = 0;
  const src = hostLiveSource(fakeCtx({
    sessionQuery: {
      observeSession: async () => ({
        get projections() { throw new Error('boom'); },
        [Symbol.dispose]: () => { disposed += 1; },
      }),
    },
  }));
  await assert.rejects(() => src.readLive('session-1'), /boom/);
  assert.equal(disposed, 1);
});

test('agents 服务缺失时子代理只报总数，不报运行数', async () => {
  const src = hostLiveSource(fakeCtx({
    sessionQuery: {
      observeSession: async () => observation({ subagentCatalog: [{ id: 'child-1' }] }),
    },
  }));
  const live = await src.readLive('session-1');
  assert.deepEqual({ total: live.agents.total, running: live.agents.running }, { total: 1, running: 0 });
});

test('agents.get 抛错（会话已回收）时算作未运行', async () => {
  const src = hostLiveSource(fakeCtx({
    sessionQuery: {
      observeSession: async () => observation({ subagentCatalog: [{ id: 'child-1' }] }),
    },
    agents: { get: () => { throw new Error('gone'); } },
  }));
  const live = await src.readLive('session-1');
  assert.deepEqual({ total: live.agents.total, running: live.agents.running }, { total: 1, running: 0 });
});

test('浮窗四段：同一份投影里带上任务明细、目标、成员与共享任务', async () => {
  const src = hostLiveSource(fakeCtx({
    sessionQuery: {
      observeSession: async () => observation({
        todos: [{ content: '读投影', status: 'in_progress' }],
        subagentCatalog: [{ id: 'child-1', label: '阶段零 API', createdAt: 5 }],
        goal: {
          goal: { objective: '按 A 版实现浮窗', phase: 'active', maxGoalRounds: 10 },
          roundsStarted: 1,
          updatedAt: 9,
        },
        agentTeam: {
          enabled: true,
          tasks: [{ id: 't12', subject: '移动 API', status: 'pending', blockedBy: [] }],
        },
      }),
    },
    agents: { get: () => ({ status: 'running' }) },
  }));
  const live = await src.readLive('session-1');
  assert.deepEqual(live.todos.items, [{ content: '读投影', status: 'in_progress' }]);
  assert.deepEqual(live.goal, {
    objective: '按 A 版实现浮窗',
    phase: 'active',
    roundsStarted: 1,
    maxRounds: 10,
    updatedAt: 9,
    blockedReason: '',
  });
  assert.deepEqual(live.agents.members, [
    { id: 'child-1', label: '阶段零 API', startAt: 5, running: true, tokens: null, activeMs: null },
  ]);
  assert.equal(live.team.enabled, true);
  assert.equal(live.team.total, 1);
  assert.equal(live.team.tasks[0].subject, '移动 API');
});

test('成员 token 从会话列表摘要取，按子会话 id 对号；读不到就 null', async () => {
  let listed = 0;
  const src = hostLiveSource(fakeCtx({
    sessionQuery: {
      observeSession: async () => observation({
        todos: [],
        subagentCatalog: [{ id: 'child-1', label: 'A', createdAt: 5 }, { id: 'child-2', label: 'B', createdAt: 6 }],
      }),
    },
    sessionController: {
      list: async () => {
        listed += 1;
        return {
          items: [
            { sessionId: 'child-1', projections: { values: { tokenUsage: { uncachedInputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 5 } } } },
            { sessionId: 'child-2', projections: { values: {} } },
          ],
        };
      },
    },
  }));
  const live = await src.readLive('session-1');
  assert.equal(listed, 1, '一次读全表，不逐条观察子会话');
  assert.deepEqual(
    live.agents.members.map((m) => [m.id, m.tokens]),
    [['child-2', null], ['child-1', 425]],
    '顺序仍按在跑优先/开始时刻，token 按 sessionId 对号',
  );
});

test('sessionController 缺失或抛错时 token 降级为 null，读投影不受影响', async () => {
  for (const controller of [
    null,
    { list: async () => { throw new Error('boom'); } },
    { list: async () => null },
  ]) {
    const src = hostLiveSource(fakeCtx({
      sessionQuery: {
        observeSession: async () => observation({ todos: [], subagentCatalog: [{ id: 'c', createdAt: 1 }] }),
      },
      sessionController: controller,
    }));
    const live = await src.readLive('session-1');
    assert.equal(live.agents.members[0].tokens, null, 'token 读不到不能让端点失败');
  }
});

test('宿主没挂 goal / agentTeam 投影时，两段分别是 null 与空团队', async () => {
  const src = hostLiveSource(fakeCtx({
    sessionQuery: { observeSession: async () => observation({ todos: [] }) },
  }));
  const live = await src.readLive('session-1');
  assert.equal(live.goal, null);
  assert.deepEqual(live.team, { enabled: false, total: 0, open: 0, tasks: [] });
});
