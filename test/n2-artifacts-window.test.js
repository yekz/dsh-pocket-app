// N2 审计回归：窗口参数必须传到宿主取数，重复构建的产物未变时不推空 patch。

import test from 'node:test';
import assert from 'node:assert/strict';

import { createArtifactsHub } from '../lib/artifacts.mjs';
import { hostArtifactsSource } from '../lib/index.js';

const presented = {
  type: 'deliverables/presented',
  seq: 12,
  data: { turn: 1, callId: 'c1', files: [{ path: '/w/a.apk' }] },
};
const windowOpts = { maxMessages: 2000, turnWindow: { minMessages: 50, minTurns: 3 } };

function fakeRes() {
  return {
    written: '',
    writeHead() {},
    write(chunk) { this.written += String(chunk); return true; },
    end(chunk) { if (chunk) this.written += String(chunk); },
    on() {},
    once() {},
  };
}

function fakeReq(url) {
  return { url, method: 'GET', on() {}, once() {} };
}

function withDebounce(fn) {
  const prev = process.env.DSH_POCKET_TEST_ARTIFACTS_DEBOUNCE_MS;
  process.env.DSH_POCKET_TEST_ARTIFACTS_DEBOUNCE_MS = '30';
  return fn().finally(() => {
    if (prev === undefined) delete process.env.DSH_POCKET_TEST_ARTIFACTS_DEBOUNCE_MS;
    else process.env.DSH_POCKET_TEST_ARTIFACTS_DEBOUNCE_MS = prev;
  });
}

const wait = () => new Promise((r) => setTimeout(r, 55));

test('loadEvents 把窗口参数交给 readSession（log-only 交付仍需完整日志）', async () => {
  let seen = null;
  const ctx = { sessionQuery: { readSession: async (_id, opts) => { seen = opts; return { events: [presented] }; } } };
  const events = await hostArtifactsSource(ctx).loadEvents('s1', new AbortController().signal, windowOpts);
  assert.deepEqual(seen, windowOpts, '第三参数不能像现在这样被丢掉');
  assert.deepEqual(events, [presented], 'log-only 交付事件不能因为窗口参数丢失');
});

test('readSession 缺失时窗口参数进入 session.history 的 payload', async () => {
  let payload = null;
  const ctx = {
    apiProxy: {
      sessions: {
        history: async (params) => { payload = params.payload; return { result: { value: { events: [presented] } } }; },
      },
    },
  };
  await hostArtifactsSource(ctx).loadEvents('s1', new AbortController().signal, { maxMessages: 80, turnWindow: { minTurns: 2 } });
  assert.equal(payload.maxMessages, 80, 'history 不该再用写死的 2000');
  assert.equal(payload.turnWindow.minTurns, 2);
});

test('touch 后产物没变则不推 patch，变了才推', () => withDebounce(async () => {
  let events = [presented];
  const hub = createArtifactsHub({
    loadEvents: async () => events,
    loadChangesSummary: async () => null,
    pollMs: 100000,
  });
  const res = fakeRes();
  await hub.handleRequest(fakeReq('/__dsh-pocket/artifacts/stream?session=s1'), res);
  assert.match(res.written, /event: snapshot/);

  hub.touch();
  await wait();
  assert.equal(res.written.includes('event: patch'), false,
    '重建后产物内容一样，不该给订阅者推一份相同 patch');

  events = [{ ...presented, seq: 13, data: { ...presented.data, files: [{ path: '/w/b.apk' }] } }];
  hub.touch();
  await wait();
  assert.match(res.written.slice(res.written.indexOf('event: patch')), /event: patch\ndata: /,
    '产物真变了必须推 patch');
  hub.stop();
}));

test('touch 带会话 id 时只重建有订阅者且属于该会话的那条', () => withDebounce(async () => {
  const eventsBySession = {
    s1: [presented],
    s2: [{ ...presented, seq: 20, data: { ...presented.data, files: [{ path: '/w/c.apk' }] } }],
  };
  let rebuilds = 0;
  const hub = createArtifactsHub({
    loadEvents: async (sid) => { rebuilds += 1; return eventsBySession[sid] ?? []; },
    loadChangesSummary: async () => null,
    pollMs: 100000,
  });
  const r1 = fakeRes();
  const r2 = fakeRes();
  await hub.handleRequest(fakeReq('/__dsh-pocket/artifacts/stream?session=s1'), r1);
  await hub.handleRequest(fakeReq('/__dsh-pocket/artifacts/stream?session=s2'), r2);
  const before = rebuilds;

  await hub.snapshot('s3'); // 无订阅者的会话
  const noSubscriber = rebuilds;
  assert.equal(noSubscriber, before + 1);

  hub.touch({ sessionId: 's1' });
  await wait();
  assert.equal(rebuilds - noSubscriber, 1, '一次事件只重建事件所属且有订阅者的会话');
  assert.equal(r1.written.includes('event: patch'), false, 's1 产物没变，不该推 patch');
  assert.equal(r2.written.includes('event: patch'), false, 's2 没收到事件，不该重建也不该推');
  hub.stop();
}));
