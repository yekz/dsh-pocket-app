// N1 审计回归：进度事件只失效所属会话，未受影响的会话必须留住缓存的 at。
// 当前实现每条进度事件 clear() 整张表，1200ms 最短重读间隔因此失效。

import test from 'node:test';
import assert from 'node:assert/strict';

import { createSessionsHub, hostSessionsSource } from '../lib/sessions.mjs';

const NOW = 1_800_000_000_000;

function fixture() {
  let clock = NOW;
  const observed = [];
  const summaries = [
    { sessionId: 'a', updatedAt: NOW, running: true, cwd: '/w' },
    { sessionId: 'b', updatedAt: NOW, running: true, cwd: '/w' },
  ];
  const ctx = {
    sessionController: { list: async () => ({ items: summaries }) },
    sessionQuery: {
      observeSession: async (id) => {
        observed.push(id);
        return { projections: { values: {} } };
      },
    },
    workspaceRegistry: { list: () => [] },
  };
  const src = hostSessionsSource(ctx, { now: () => clock });
  return {
    src,
    summaries,
    observed,
    advance: (ms) => { clock += ms; },
  };
}

test('invalidateProgress 带会话 id 时只丢那一条进度缓存，别的会话继续复用 at', async () => {
  const fx = fixture();
  await fx.src.listTasks(fx.summaries);
  assert.deepEqual(fx.observed, ['a', 'b'], '首轮两条各读一次');

  fx.advance(100);
  fx.src.invalidateProgress('a');
  await fx.src.listTasks(fx.summaries);

  assert.equal(fx.observed.filter((id) => id === 'b').length, 1,
    '未受影响的 b 必须命中 1200ms 最短重读窗口，不能被整表清空');
  assert.equal(fx.observed.filter((id) => id === 'a').length, 2,
    '事件所属的 a 必须重读投影');
});

test('hub.touch 的进度事件带 sessionId 时也只重读该会话', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const fx = fixture();
  const hub = createSessionsHub({
    now: () => NOW,
    listWorkspaces: () => [],
    refreshDebounceMs: 300,
    ...fx.src,
  });
  await hub.snapshot();
  assert.deepEqual(fx.observed, ['a', 'b']);

  fx.advance(100);
  hub.touch({ type: 'task/updated', sessionId: 'a' });
  t.mock.timers.tick(300);
  await new Promise((r) => setImmediate(r));

  assert.equal(fx.observed.filter((id) => id === 'b').length, 1,
    'b 没收到事件，不该被 a 的进度事件连带重开投影租约');
  assert.equal(fx.observed.filter((id) => id === 'a').length, 2);
  hub.stop();
});

test('带 parentSessionId 的进度事件同时失效子会话所属的父会话', async () => {
  const fx = fixture();
  await fx.src.listTasks(fx.summaries);
  fx.advance(100);
  fx.src.invalidateProgress('child-1', 'a');
  await fx.src.listTasks(fx.summaries);
  assert.equal(fx.observed.filter((id) => id === 'a').length, 2, '父会话条目要一起失效');
  assert.equal(fx.observed.filter((id) => id === 'b').length, 1, '无关会话仍保留 at');
});
