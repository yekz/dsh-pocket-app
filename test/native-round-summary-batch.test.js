// S2 先红：一次请求带多个轮号，服务端只读一次历史，算完所有可见轮。
// 单轮路径（实时轮末）保持原形状，批量路径返回 summaries 字典。
import test from 'node:test';
import assert from 'node:assert/strict';

import { createNativeRoundSummary, NATIVE_ROUND_SUMMARY_PATH } from '../lib/native/round-summary.mjs';

function userEvent(seq, turn, text, time) {
  return {
    seq, type: 'user/message', time,
    data: { turn, source: { kind: 'user' }, content: [{ type: 'text', text }] },
  };
}

function assistantEvent(seq, turn, text, time, inputTokens) {
  return {
    seq, type: 'assistant/message', time,
    data: {
      turn, step: 1,
      message: { content: [{ type: 'text', text }] },
      usage: { inputTokens, outputTokens: 5, at: time },
    },
  };
}

function eventsWithLatestSeq(latestSeq) {
  const base = latestSeq - 5;
  return [
    userEvent(base, 1, '第一轮', 1000),
    assistantEvent(base + 1, 1, '答一', 2000, 10),
    userEvent(base + 2, 2, '第二轮', 3000),
    assistantEvent(base + 3, 2, '答二', 4000, 20),
    { seq: latestSeq, type: 'turn/end', time: 5000, data: { turn: 2, reason: { kind: 'completed' } } },
  ];
}

function fakeRes() {
  return {
    status: 0, headers: null, body: '',
    writeHead(code, headers) { this.status = code; this.headers = headers; },
    end(text) { this.body = String(text ?? ''); },
  };
}

function fakePost(body) {
  return {
    url: NATIVE_ROUND_SUMMARY_PATH,
    method: 'POST',
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); },
  };
}

function makeHandler(eventsFn = () => eventsWithLatestSeq(100)) {
  const reads = [];
  const artifactsCalls = [];
  const handler = createNativeRoundSummary({
    nativeHistory: {
      readEvents: async (sessionId, beforeSeq = 0) => {
        reads.push([sessionId, beforeSeq]);
        return { ok: true, events: eventsFn(), hasMore: false };
      },
    },
    artifactsHub: {
      snapshot: async () => { artifactsCalls.push(1); return { artifacts: [] }; },
    },
  });
  return { handler, reads, artifactsCalls };
}

test('批量请求只读一次历史事件，一次算出所有可见轮', async () => {
  const { handler, reads } = makeHandler();
  const res = fakeRes();
  await handler.handleRequest(fakePost({ sessionId: 's1', turns: [1, 2] }), res);
  assert.equal(res.status, 200);
  const out = JSON.parse(res.body);
  assert.equal(out.ok, true);
  assert.deepEqual(Object.keys(out.summaries).sort(), ['1', '2']);
  assert.equal(out.summaries['1'].round, 1);
  assert.equal(out.summaries['1'].tokens.input, 10);
  assert.equal(out.summaries['2'].round, 2);
  assert.equal(out.summaries['2'].tokens.input, 20);
  assert.equal(reads.length, 1, '两轮只产生一次 session.history 读取');
});

test('相同 latestSeq 重复请求命中逐轮缓存，不重复折产物', async () => {
  let latestSeq = 100;
  const { handler, artifactsCalls } = makeHandler(() => eventsWithLatestSeq(latestSeq));
  const first = fakeRes();
  await handler.handleRequest(fakePost({ sessionId: 's1', turns: [1, 2] }), first);
  assert.equal(JSON.parse(first.body).ok, true);
  assert.equal(artifactsCalls.length, 1, '首轮要折一次产物');

  const second = fakeRes();
  await handler.handleRequest(fakePost({ sessionId: 's1', turns: [1, 2] }), second);
  assert.equal(JSON.parse(second.body).ok, true);
  assert.equal(artifactsCalls.length, 1, '同一 (sessionId,turn,latestSeq) 命中缓存，不再 stat 与折产物');

  latestSeq = 200;
  const third = fakeRes();
  await handler.handleRequest(fakePost({ sessionId: 's1', turns: [1, 2] }), third);
  assert.equal(JSON.parse(third.body).ok, true);
  assert.equal(artifactsCalls.length, 2, 'latestSeq 变了必须重算，不能拿旧摘要盖新轮');
});

test('单轮 GET 路径保持原形状，供实时轮末继续使用', async () => {
  const { handler } = makeHandler();
  const res = fakeRes();
  await handler.handleRequest({ url: `${NATIVE_ROUND_SUMMARY_PATH}?sessionId=s1&turn=2`, method: 'GET' }, res);
  const out = JSON.parse(res.body);
  assert.equal(out.ok, true);
  assert.equal(out.summary.round, 2);
  assert.equal(out.summaries, undefined, '单轮路径不能改成批量形状');
});
