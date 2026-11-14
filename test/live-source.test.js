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
  assert.deepEqual(live.todos, { total: 2, pending: 0, inProgress: 1, completed: 1 });
  assert.deepEqual(live.agents, { total: 2, running: 1 });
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
  assert.deepEqual(live.agents, { total: 1, running: 0 });
});

test('agents.get 抛错（会话已回收）时算作未运行', async () => {
  const src = hostLiveSource(fakeCtx({
    sessionQuery: {
      observeSession: async () => observation({ subagentCatalog: [{ id: 'child-1' }] }),
    },
    agents: { get: () => { throw new Error('gone'); } },
  }));
  const live = await src.readLive('session-1');
  assert.deepEqual(live.agents, { total: 1, running: 0 });
});
