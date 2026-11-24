// 底栏计数：纯折叠函数 + 短缓存中枢。
// 判据是「底栏上的数字与宿主 UI 一致」：todos 按 status 折、子代理按 catalog 折、
// 运行态只看 agents 服务报的 running，不猜。

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  childTokenTotals,
  createLiveHub,
  emptyLive,
  summarizeAgents,
  summarizeGoal,
  summarizeLive,
  summarizeTeam,
  tokenTotalOf,
  todoItems,
  LIVE_PATH,
} from '../lib/live.mjs';

test('折叠：任务按状态计数，总数含认不出的状态', () => {
  const counts = summarizeLive({
    todos: [
      { content: 'a', status: 'completed' },
      { content: 'b', status: 'in_progress' },
      { content: 'c', status: 'pending' },
      { content: 'd', status: 'pending' },
      { content: 'e', status: 'paused' },
    ],
  });
  assert.deepEqual(counts.todos, { total: 5, pending: 2, inProgress: 1, completed: 1 });
});

test('折叠：子代理按目录条数算，运行数只认 runningIds 里的', () => {
  const counts = summarizeLive({
    catalog: [{ id: 's1' }, { id: 's2' }, { id: 's3' }],
    runningIds: ['s1', 's3', 'gone'],
  });
  assert.deepEqual(counts.agents, { total: 3, running: 2 });
});

test('折叠：投影为空 / 形状不对时都是 0，不抛错', () => {
  for (const input of [undefined, {}, { todos: null, catalog: null }, { todos: 'x', catalog: 7 }]) {
    const counts = summarizeLive(input);
    assert.deepEqual(counts.todos, { total: 0, pending: 0, inProgress: 0, completed: 0 });
    assert.deepEqual(counts.agents, { total: 0, running: 0 });
  }
});

test('缓存：窗口内复用同一份读数，touch 后重算', async () => {
  let calls = 0;
  let clock = 1_000;
  const hub = createLiveHub({
    readLive: async (id) => {
      calls += 1;
      return { ...emptyLive(id), available: true, todos: { total: calls, pending: 0, inProgress: 0, completed: 0 }, agents: { total: 0, running: 0 } };
    },
    now: () => clock,
    cacheMs: 1_000,
  });
  assert.equal((await hub.snapshot('s1')).todos.total, 1);
  assert.equal((await hub.snapshot('s1')).todos.total, 1, '窗口内不该重复读宿主');
  clock = 2_100;
  assert.equal((await hub.snapshot('s1')).todos.total, 2, '过窗口后要重读');
  hub.touch('s1');
  assert.equal((await hub.snapshot('s1')).todos.total, 3, '会话有事件要立刻失效');
  hub.stop();
});

test('缓存：不同会话各存一份，touch 不带会话清空全部', async () => {
  const seen = [];
  const hub = createLiveHub({ readLive: async (id) => { seen.push(id); return emptyLive(id); } });
  await hub.snapshot('a');
  await hub.snapshot('b');
  assert.equal(hub.cachedSessions, 2);
  hub.touch();
  assert.equal(hub.cachedSessions, 0);
  await hub.snapshot('a');
  assert.deepEqual(seen, ['a', 'b', 'a']);
  hub.stop();
});

test('取数失败降级为空计数并留一行告警，不打挂端点', async () => {
  const warnings = [];
  const hub = createLiveHub({
    readLive: async () => { throw new Error('observeSession exploded'); },
    log: { warn: (line) => warnings.push(line) },
  });
  const body = await hub.snapshot('s1');
  assert.equal(body.available, false);
  assert.equal(body.sessionId, 's1');
  assert.equal(body.todos.total, 0);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /任务计数降级/);
  hub.stop();
});

test('缓存条数有上限，异常多的会话不会让内存一直涨', async () => {
  const hub = createLiveHub({ readLive: async (id) => emptyLive(id), maxSessions: 2 });
  await hub.snapshot('a');
  await hub.snapshot('b');
  await hub.snapshot('c');
  assert.equal(hub.cachedSessions, 2);
  hub.stop();
});

test('端点：只认自己的路径，别的一律 404', async () => {
  const hub = createLiveHub({ readLive: async () => emptyLive() });
  const res = fakeRes();
  await hub.handleRequest({ url: '/__dsh-pocket/other' }, res);
  assert.equal(res.status, 404);
  hub.stop();
});

test('端点：把 session 查询参数交给取数函数，响应禁止缓存', async () => {
  const asked = [];
  const hub = createLiveHub({ readLive: async (id) => { asked.push(id); return emptyLive(id); } });
  const res = fakeRes();
  await hub.handleRequest({ url: `${LIVE_PATH}?session=session-42&x=1` }, res);
  assert.deepEqual(asked, ['session-42']);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store', '计数是实时的，中间层不能缓存');
  assert.equal(JSON.parse(res.body).sessionId, 'session-42');
  hub.stop();
});

test('端点：没有 session 参数时返回空计数，不调用取数', async () => {
  let called = 0;
  const hub = createLiveHub({ readLive: async (id) => { called += 1; return emptyLive(id); } });
  const res = fakeRes();
  await hub.handleRequest({ url: LIVE_PATH }, res);
  assert.equal(called, 0);
  assert.equal(JSON.parse(res.body).sessionId, null);
  hub.stop();
});

function fakeRes() {
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers = {}) { this.status = status; this.headers = headers; },
    end(chunk = '') { this.body = String(chunk); },
  };
}

// ---- 子代理明细（抽屉「进行中」行下面的树）----
// 底栏只要两个数，抽屉要的是「谁在跑、叫他什么、跑了多久」。
// 判据与底栏同一份投影与同一个 agents 服务，不可能两处各报一个数。

test('明细：只列在跑的，按 startedAt 升序，叫不出名字的用 id', () => {
  const out = summarizeAgents({
    catalog: [
      { id: 'a2', label: '复核交互', createdAt: 2_000 },
      { id: 'a1', createdAt: 1_000 },
      { id: 'a3', label: '已收工', createdAt: 500 },
    ],
    runningIds: ['a2', 'a1'],
    now: 10_000,
  });
  assert.equal(out.total, 3);
  assert.equal(out.working, 2);
  assert.deepEqual(out.rows.map((r) => r.label), ['a1', '复核交互'], '在跑的按开始时间排，名字缺就退回 id');
  assert.deepEqual(out.rows.map((r) => r.startAt), [1_000, 2_000]);
});

test('明细：读不到 catalog 时给空数组，不抛错', () => {
  for (const input of [undefined, {}, { catalog: null }, { catalog: 'x' }]) {
    const out = summarizeAgents(input);
    assert.equal(out.total, 0);
    assert.equal(out.working, 0);
    assert.deepEqual(out.rows, []);
  }
});

// ---- 浮窗四段：任务明细 / 目标 / 团队 / 共享任务 ----
// 卡片要的是「一条一条」，计数胶囊要的是「几个数」：明细另开函数，
// 不动 summarizeLive 的既有形状（底栏与抽屉都按那个形状断言）。

test('任务明细：保持原顺序，只留 content 与 status', () => {
  const items = todoItems([
    { content: '读 live.mjs', status: 'completed', id: 'x' },
    { content: '画四张卡', status: 'in_progress' },
    { content: '真机走一遍', status: 'pending' },
  ]);
  assert.deepEqual(items, [
    { content: '读 live.mjs', status: 'completed' },
    { content: '画四张卡', status: 'in_progress' },
    { content: '真机走一遍', status: 'pending' },
  ]);
});

test('任务明细：上限 60 条，读不到时给空数组', () => {
  const many = Array.from({ length: 80 }, (_, i) => ({ content: 't' + i, status: 'pending' }));
  assert.equal(todoItems(many).length, 60);
  for (const input of [undefined, null, {}, 'x']) assert.deepEqual(todoItems(input), []);
});

test('目标：没有目标时回 null，有目标时折成浮窗要的字段', () => {
  assert.equal(summarizeGoal(null), null);
  assert.equal(summarizeGoal({}), null);
  const out = summarizeGoal({
    goal: {
      id: 'g1',
      revision: 3,
      objective: '按 A 版实现浮窗',
      phase: 'active',
      maxGoalRounds: 10,
    },
    roundsStarted: 2,
    createdAt: 1_000,
    updatedAt: 2_000,
  });
  assert.deepEqual(out, {
    objective: '按 A 版实现浮窗',
    phase: 'active',
    roundsStarted: 2,
    maxRounds: 10,
    updatedAt: 2_000,
    blockedReason: '',
  });
});

test('目标：受阻时带上原因，目标正文超长截到 400 字', () => {
  const out = summarizeGoal({
    goal: {
      objective: 'x'.repeat(600),
      phase: 'blocked',
      maxGoalRounds: 10,
      blockedReason: { code: 'no-approval', message: '等用户放行' },
    },
    roundsStarted: 4,
    updatedAt: 5_000,
  });
  assert.equal(out.objective.length, 401, '400 字 + 一个省略号');
  assert.equal(out.phase, 'blocked');
  assert.equal(out.blockedReason, '等用户放行');
  assert.equal(out.roundsStarted, 4);
});

test('团队：只列未删除的任务，标注就绪与前置数', () => {
  const out = summarizeTeam({
    enabled: true,
    tasks: [
      { id: 't12', subject: '移动 API 与流式安全收敛', status: 'in_progress', ownerName: 't12-code', blockedBy: [] },
      { id: 't15', subject: '中转转发核心可靠性', status: 'pending', ownerName: 't15-code', blockedBy: [] },
      { id: 't11', subject: '宿主选路与重连可靠性', status: 'pending', blockedBy: ['t12'] },
      { id: 't09', subject: '已收工', status: 'completed', blockedBy: [] },
      { id: 't08', subject: '已删', status: 'deleted', blockedBy: [] },
    ],
  });
  assert.equal(out.enabled, true);
  assert.equal(out.total, 4, 'deleted 不进总数');
  assert.equal(out.open, 3, 'completed 不算未完成');
  assert.deepEqual(out.tasks.map((t) => t.id), ['t12', 't15', 't11', 't09']);
  assert.deepEqual(out.tasks[1], {
    id: 't15',
    subject: '中转转发核心可靠性',
    status: 'pending',
    ownerName: 't15-code',
    ready: true,
    blockedBy: 0,
  });
  assert.equal(out.tasks[2].ready, false, '有前置就不算就绪');
  assert.equal(out.tasks[2].blockedBy, 1);
});

test('团队：上限 50 条，宿主没挂团队投影时回空团队', () => {
  const many = Array.from({ length: 70 }, (_, i) => ({ id: 't' + i, subject: 's', status: 'pending', blockedBy: [] }));
  assert.equal(summarizeTeam({ enabled: true, tasks: many }).tasks.length, 50);
  assert.deepEqual(summarizeTeam(undefined), { enabled: false, total: 0, open: 0, tasks: [] });
  assert.deepEqual(summarizeTeam({ enabled: false }), { enabled: false, total: 0, open: 0, tasks: [] });
});

test('成员明细：列全部子代，在跑的排前面，再按开始时间倒序', () => {
  const out = summarizeAgents({
    catalog: [
      { id: 'old', label: '早收工', createdAt: 100 },
      { id: 'run1', label: '阶段零 API', createdAt: 300 },
      { id: 'run2', label: '中转转发', createdAt: 200 },
      { id: 'idle', label: '空转', createdAt: 400 },
    ],
    runningIds: ['run1', 'run2'],
  });
  assert.deepEqual(out.members.map((m) => m.id), ['run1', 'run2', 'idle', 'old'], '在跑的在前，其余按开始时间倒序');
  assert.deepEqual(out.members.map((m) => m.running), [true, true, false, false]);
  assert.deepEqual(out.members[0], { id: 'run1', label: '阶段零 API', startAt: 300, running: true, tokens: null, activeMs: null });
});

// ---- 子代理消耗 token（浮窗团队卡右侧读数）----
// 口径与 DSH 自己的子代理面板一致：四项相加。缺项/非数字不猜 0，给 null 让壳不画。

test('tokenTotalOf：四项相加，与宿主子代理面板同口径', () => {
  assert.equal(tokenTotalOf({ uncachedInputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 5 }), 425);
  assert.equal(tokenTotalOf({ uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }), 0);
});

test('tokenTotalOf：缺项、负数、字符串一律 null，不让壳画 0', () => {
  for (const usage of [null, undefined, {}, 'x', { uncachedInputTokens: 1 }, { outputTokens: -2 }, { cacheReadTokens: '3' }]) {
    assert.equal(tokenTotalOf(usage), null, `${JSON.stringify(usage)} 不该折出数字`);
  }
});

test('childTokenTotals：只收 catalog 里子会话的 token，按 sessionId 对号', () => {
  const summaries = [
    { sessionId: 'a', projections: { values: { tokenUsage: { uncachedInputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 5 } } } },
    { sessionId: 'b', projections: { values: { tokenUsage: { uncachedInputTokens: 10, outputTokens: 10, cacheReadTokens: 10, cacheWriteTokens: 10 } } } },
    { sessionId: 'outside', projections: { values: { tokenUsage: { uncachedInputTokens: 999, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } } } },
  ];
  const map = childTokenTotals(summaries, [{ id: 'a' }, { id: 'b' }]);
  assert.equal(map.get('a'), 425);
  assert.equal(map.get('b'), 40);
  assert.equal(map.has('outside'), false, '不在 catalog 里的会话不进团队卡');
});

test('childTokenTotals：摘要缺投影时给空表，不抛错', () => {
  for (const summaries of [undefined, null, 'x', [null, {}, { sessionId: 'a' }]]) {
    assert.equal(childTokenTotals(summaries, [{ id: 'a' }]).size, 0);
  }
});

test('成员明细带 token 读数：catalog 有数就带上，没有就 null', () => {
  const out = summarizeAgents({
    catalog: [{ id: 'a', label: 'A', createdAt: 100 }, { id: 'b', label: 'B', createdAt: 200 }],
    runningIds: ['a'],
    tokenTotals: new Map([['a', 42_000]]),
  });
  assert.deepEqual(
    out.members.map((m) => [m.id, m.tokens]),
    [['a', 42_000], ['b', null]],
    '在跑的在前，无 token 的留 null 让壳不画这一格',
  );
});
