// M-10 先红：deriveTurns 会跳过空正文的 user/message，不建 user turn。
// lib/round-summary.mjs 若照数这类事件，步骤与耗时会错配到相邻轮。
// 这里钉住：空正文事件既不占 fallback 轮号，也不能把窗口判成权威轮号日志。

import test from 'node:test';
import assert from 'node:assert/strict';

import { summarizeRound } from '../lib/round-summary.mjs';
import { createNativeRoundSummary, NATIVE_ROUND_SUMMARY_PATH } from '../lib/native/round-summary.mjs';

/** 真人消息；text 为空即 deriveTurns 会跳过的那种事件。 */
function user(text, time, turn) {
  const data = { source: { kind: 'user' }, content: [{ type: 'text', text }] };
  if (turn !== undefined) data.turn = turn;
  return { type: 'user/message', time, data };
}

function assistantTurn() {
  return { role: 'assistant', text: '答', time: null, thoughts: 0, tools: 0, blocks: [], usage: null };
}

/** 一步完整事件：首 token 1500、结束 2000，起点 1100。 */
function oneStep() {
  return [
    { type: 'step/start', time: 1100, data: { step: 1 } },
    { type: 'assistant/message', time: 2000, data: { step: 1, stream: [
      { type: 'text-chunks', time0: 1500, dt: [], texts: ['答'] },
    ], usage: { outputTokens: 10 } } },
    { type: 'step/end', time: 2100, data: { step: 1 } },
  ];
}

test('空正文真人消息不占轮号，步骤与耗时归属紧随的真人轮', () => {
  const events = [user('', 900), user('真问题', 1000), ...oneStep()];
  const out = summarizeRound({ turnNo: 1, turn: assistantTurn(), events });
  assert.equal(out.summary.round, 1, '第 1 个非空真人消息才是第 1 轮');
  assert.equal(out.summary.steps, 1, '步骤不能被空正文消息挤到第 2 轮');
  assert.equal(out.summary.firstTokenAvgMs, 400);
  assert.equal(out.summary.modelMs, 900);
  assert.equal(out.summary.tokPerSecond, 20);
});

test('窗口里只有空正文真人消息时没有轮起点，指标留 null', () => {
  const events = [
    user('', 800), user('', 900),
    { type: 'step/start', time: 1000, data: { step: 1 } },
    { type: 'step/end', time: 1100, data: { step: 1 } },
  ];
  const out = summarizeRound({ turnNo: 2, turn: assistantTurn(), events });
  assert.equal(out.summary.round, null, '空正文消息不能凭计数造出第 2 轮');
  assert.equal(out.summary.steps, null);
});

test('空正文消息上的 data.turn 不把整窗判成权威轮号日志', () => {
  const events = [user('', 900, 7), user('真问题', 1000), ...oneStep()];
  const out = summarizeRound({ turnNo: 1, turn: assistantTurn(), events });
  assert.equal(out.summary.round, 1, '被 deriveTurns 跳过的事件不该提供权威轮号');
  assert.equal(out.summary.steps, 1, '无权威轮号时步骤按真人轮序号归属');
  assert.equal(out.summary.firstTokenAvgMs, 400);
});

function fakeRes() {
  return {
    status: 0, body: '',
    writeHead(code) { this.status = code; },
    end(text) { this.body = String(text ?? ''); },
  };
}

test('端点链路：空正文消息后的步骤折进真人轮，不落到下一轮', async () => {
  const events = [user('', 900), user('真问题', 1000), ...oneStep()];
  const handler = createNativeRoundSummary({
    nativeHistory: { readEvents: async () => ({ ok: true, events }) },
    artifactsHub: { snapshot: async () => ({ artifacts: [] }) },
  });
  const res = fakeRes();
  await handler.handleRequest({ url: `${NATIVE_ROUND_SUMMARY_PATH}?sessionId=s1&turn=1`, method: 'GET' }, res);
  assert.equal(res.status, 200);
  const out = JSON.parse(res.body);
  assert.equal(out.ok, true);
  assert.equal(out.summary.round, 1);
  assert.equal(out.summary.steps, 1, '端点必须把步骤算进 deriveTurns 选出的轮');
});
