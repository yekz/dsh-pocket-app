// 会话快照中枢（createSessionsHub）：端点响应、SSE 帧、防抖、按需轮询。
// 这里用假 req/res 直接打 handleRequest，不启真实 HTTP —— 端点契约与代理鉴权是两件事，
// 鉴权由代理统一负责（test/proxy 覆盖），中枢只保证「给什么数据、按什么节奏推」。

import test from 'node:test';
import assert from 'node:assert/strict';

import { createSessionsHub, SESSIONS_PATH, SESSIONS_STREAM_PATH } from '../lib/sessions.mjs';

const HOUR = 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

function fakeRes() {
  const chunks = [];
  let head = null;
  let ended = false;
  return {
    writeHead(code, headers) { head = { code, headers }; },
    write(chunk) { chunks.push(String(chunk)); },
    end(chunk) { if (chunk !== undefined) chunks.push(String(chunk)); ended = true; },
    on() {},
    once() {},
    get head() { return head; },
    get body() { return chunks.join(''); },
    get ended() { return ended; },
  };
}

function fakeReq(url) {
  const listeners = new Map();
  return {
    url,
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
    },
    emit(event) {
      for (const fn of listeners.get(event) ?? []) fn();
    },
  };
}

function summary(id, extra = {}) {
  return { sessionId: id, updatedAt: NOW - HOUR, running: false, blank: false, agentAvailable: true, cwd: '/work/alpha', ...extra };
}

function makeHub(overrides = {}) {
  const calls = { summaries: 0 };
  const hub = createSessionsHub({
    now: () => NOW,
    listSummaries: async () => {
      calls.summaries += 1;
      return [
        summary('s1', { projections: { kind: 'cached', asOfSeq: 1, values: { title: '性能审计' } } }),
        summary('s-gone'),
      ];
    },
    listWorkspaces: () => [{ id: 'w1', title: 'Alpha', path: '/work/alpha', status: 'ok' }],
    archivedIds: () => ['s-gone'],
    pinnedIds: () => [],
    refreshDebounceMs: 300,
    pollMs: 30000,
    ...overrides,
  });
  return { hub, calls };
}

test('GET 会话快照：200 + JSON，已归档会话不在里面', async () => {
  const { hub } = makeHub();
  const res = fakeRes();
  await hub.handleRequest(fakeReq(SESSIONS_PATH), res);

  assert.equal(res.head.code, 200);
  assert.match(res.head.headers['content-type'], /application\/json/);
  const body = JSON.parse(res.body);
  assert.equal(body.generatedAt, NOW);
  assert.deepEqual(body.workspaces.map((w) => w.id), ['w1']);
  assert.deepEqual(body.workspaces[0].sessions.map((s) => s.id), ['s1']);
  assert.equal(body.workspaces[0].sessions[0].title, '性能审计');
});

test('未知路径：404，不泄漏索引', async () => {
  const { hub } = makeHub();
  const res = fakeRes();
  await hub.handleRequest(fakeReq('/__dsh-pocket/sessions/nope'), res);

  assert.equal(res.head.code, 404);
  assert.equal(res.body.includes('性能审计'), false);
});

test('SSE：连上先给带全量数据的 snapshot，变更后只给 signal 帧', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { hub } = makeHub();
  const req = fakeReq(SESSIONS_STREAM_PATH);
  const res = fakeRes();

  await hub.handleRequest(req, res);
  assert.equal(res.head.code, 200);
  assert.match(res.head.headers['content-type'], /text\/event-stream/);
  assert.match(res.body, /event: snapshot/);
  assert.match(res.body, /retry: 3000/);
  assert.equal(hub.subscriberCount, 1);

  const before = res.body.length;
  hub.touch();
  hub.touch(); // 防抖：两次变更只重算一次
  t.mock.timers.tick(300);
  await new Promise((resolve) => setImmediate(resolve));

  const appended = res.body.slice(before);
  assert.match(appended, /^event: signal\ndata: \{\}\n\n$/, '变更帧只发信号，不再重发整份快照');
  assert.ok(Buffer.byteLength(appended) < 100, '信号帧必须小于 100 字节');
  assert.equal(appended.includes('性能审计'), false, '帧体不能带会话明细');
  assert.match(res.body.slice(0, before), /性能审计/, '首帧 snapshot 仍要带全量数据');

  hub.stop();
});

test('并发取快照只构建一次', async () => {
  const { hub, calls } = makeHub();
  await Promise.all([hub.snapshot(), hub.snapshot(), hub.snapshot()]);
  assert.equal(calls.summaries, 1);
});

test('没人订阅时不跑兜底轮询；订阅后按间隔重算', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { hub, calls } = makeHub({ pollMs: 1000 });

  await hub.snapshot();
  const afterFirst = calls.summaries;
  t.mock.timers.tick(5000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.summaries, afterFirst, '没有订阅者不该反复算');

  const req = fakeReq(SESSIONS_STREAM_PATH);
  await hub.handleRequest(req, fakeRes());
  t.mock.timers.tick(1000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(calls.summaries > afterFirst, '有订阅者后按 pollMs 刷新');

  hub.stop();
});

test('宿主取数抛错时降级为空列表，不把端点打挂', async () => {
  const { hub } = makeHub({
    listSummaries: async () => { throw new Error('sessionController 不可用'); },
    listWorkspaces: () => { throw new Error('workspaceRegistry 不可用'); },
  });
  const res = fakeRes();
  await hub.handleRequest(fakeReq(SESSIONS_PATH), res);

  assert.equal(res.head.code, 200);
  const body = JSON.parse(res.body);
  assert.deepEqual(body.workspaces, []);
});

// 子代理明细跟着会话行一起下发：壳解析 `agents` 才知道那一行下面要不要画树。
test('快照里带子代理明细：没读到时是 null，读到就原样下发', async () => {
  const hub = createSessionsHub({
    now: () => NOW,
    listSummaries: async () => [summary('s1'), summary('s2')],
    listWorkspaces: () => [{ id: 'w1', title: 'Alpha', path: '/work/alpha', status: 'ok' }],
    listTasks: async () => ({ s1: { total: 2, completed: 1, inProgress: 1, pending: 0 } }),
    listAgents: async () => ({ s1: { total: 3, working: 1, rows: [{ id: 'c1', label: '画设计稿', startAt: 5 }] } }),
    archivedIds: () => [],
    pinnedIds: () => [],
  });
  const res = fakeRes();
  await hub.handleRequest(fakeReq(SESSIONS_PATH), res);
  const body = JSON.parse(res.body);
  const rows = body.workspaces.flatMap((w) => w.sessions);
  const s1 = rows.find((r) => r.id === 's1');
  const s2 = rows.find((r) => r.id === 's2');
  assert.deepEqual(s1.agents, { total: 3, working: 1, rows: [{ id: 'c1', label: '画设计稿', startAt: 5, waiting: '' }] });
  assert.equal(s2.agents, null, '没有明细就是 null，壳据此不画树');
});
