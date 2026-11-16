// 底栏计数：纯折叠函数 + 短缓存中枢。
// 判据是「底栏上的数字与宿主 UI 一致」：todos 按 status 折、子代理按 catalog 折、
// 运行态只看 agents 服务报的 running，不猜。

import test from 'node:test';
import assert from 'node:assert/strict';

import { createLiveHub, emptyLive, summarizeAgents, summarizeLive, LIVE_PATH } from '../lib/live.mjs';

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
