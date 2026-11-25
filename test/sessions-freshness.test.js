// 推流同步时效（方案 A）：子代理/任务事件必须让抽屉快照重读进度，普通事件不重读。
// 根因：子代理 catalog 事件落在子会话，父会话 updatedAt 不变 → taskStampOf 不变 →
// progressCache 命中复用旧计数；touch() 又不清缓存 → 推帧一直是旧值，只能等兜底轮询。
// 这里把 hostSessionsSource 与 createSessionsHub 组合起来端到端测：真缓存、真推帧。

import test from 'node:test';
import assert from 'node:assert/strict';

import { createSessionsHub, hostSessionsSource, SESSIONS_STREAM_PATH } from '../lib/sessions.mjs';

const NOW = 1_800_000_000_000;
const PARENT = { sessionId: 'p1', updatedAt: NOW - 1000, running: true, cwd: '/work/alpha' };

function fakeRes() {
  const chunks = [];
  return {
    writeHead() {},
    write(chunk) { chunks.push(String(chunk)); },
    end() {},
    on() {},
    get body() { return chunks.join(''); },
  };
}

function fakeReq(url) {
  return { url, on() {}, once() {} };
}

/** 取最后一帧 snapshot 里的会话行；变更帧只发 signal，全量数据由壳重新 GET。 */
function lastRow(body, id) {
  let event = '';
  let last = null;
  for (const line of body.split('\n')) {
    if (line.startsWith('event: ')) { event = line.slice(7); continue; }
    if (event !== 'snapshot' || !line.startsWith('data: ')) continue;
    try { last = JSON.parse(line.slice(6)); } catch { /* 非 JSON 帧 */ }
  }
  return last?.workspaces?.flatMap((w) => w.sessions).find((s) => s.id === id) ?? null;
}

function makeFixture({ catalog, onObserve } = {}) {
  let current = catalog ?? [{ id: 'c1' }, { id: 'c2' }];
  let observeCalls = 0;
  let clock = NOW;
  const ctx = {
    sessionController: { list: async () => ({ items: [PARENT] }) },
    sessionQuery: {
      observeSession: async () => {
        observeCalls += 1;
        onObserve?.(observeCalls);
        return { projections: { values: { subagentCatalog: current } } };
      },
    },
    agents: { get: () => ({ status: 'running' }) },
    workspaceRegistry: { list: () => [{ id: 'w1', title: 'Alpha', path: '/work/alpha', status: () => 'ok' }] },
  };
  const hub = createSessionsHub({
    now: () => clock,
    refreshDebounceMs: 300,
    ...hostSessionsSource(ctx),
  });
  return {
    hub,
    setCatalog: (next) => { current = next; },
    get observeCalls() { return observeCalls; },
    advance: (ms) => { clock += ms; },
  };
}

test('子代理 catalog 事件后，SSE 只发 signal，重取的快照计数变新', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const fx = makeFixture();
  const res = fakeRes();
  await fx.hub.handleRequest(fakeReq(SESSIONS_STREAM_PATH), res);
  assert.equal(lastRow(res.body, 'p1')?.agents?.total, 2, '首次快照读到 2 个子代理');

  fx.setCatalog([{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }]);
  const before = fx.observeCalls;
  const mark = res.body.length;
  fx.hub.touch({ type: 'subagent/catalog' });
  t.mock.timers.tick(300);
  await new Promise((r) => setImmediate(r));

  assert.ok(fx.observeCalls > before, '子代理事件必须清掉进度缓存并重读投影');
  assert.match(res.body.slice(mark), /^event: signal\ndata: \{\}\n\n$/, '变更帧只发信号');
  const fresh = await fx.hub.snapshot();
  const row = fresh.workspaces.flatMap((w) => w.sessions).find((s) => s.id === 'p1');
  assert.equal(row?.agents?.total, 3, '壳收到信号后重取快照，计数要变新');
  fx.hub.stop();
});

test('普通事件不重读子代理投影，防缓存风暴', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const fx = makeFixture();
  const res = fakeRes();
  await fx.hub.handleRequest(fakeReq(SESSIONS_STREAM_PATH), res);
  assert.equal(fx.observeCalls, 1, '首次快照读一次');

  fx.hub.touch({ type: 'session/title' });
  t.mock.timers.tick(300);
  await new Promise((r) => setImmediate(r));

  assert.equal(fx.observeCalls, 1, '普通事件不该清进度缓存，否则 24 条会话全部重开租约');
  fx.hub.stop();
});

test('兜底轮询默认间隔不超过 10 秒', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let summaries = 0;
  const hub = createSessionsHub({
    now: () => NOW,
    listSummaries: async () => { summaries += 1; return [PARENT]; },
    listWorkspaces: () => [],
  });
  await hub.handleRequest(fakeReq(SESSIONS_STREAM_PATH), fakeRes());
  const start = summaries;

  t.mock.timers.tick(9000);
  await new Promise((r) => setImmediate(r));
  assert.ok(summaries > start, '有订阅者时 9 秒内必须至少兜底刷新一次（默认 5–10 秒）');
  hub.stop();
});
