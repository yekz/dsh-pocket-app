// 真实宿主的 user/message 不带 data.turn，工具 / 步骤事件才带权威轮号。
// 历史回放必须把权威轮号传到所有 assistant turn，否则总结卡会拿窗口计数猜轮号。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { deriveTurns } from '../lib/native/history.mjs';

const realUser = (text) => ({
  type: 'user/message',
  time: 1000,
  data: { source: { kind: 'user' }, content: [{ type: 'text', text }] },
});
const context = (kind) => ({
  type: 'user/message',
  time: 1010,
  data: { source: { kind }, content: [{ type: 'text', text: '注入' }] },
});
const toolCall = (turn) => ({
  type: 'tool/call',
  time: 1100,
  data: { turn, step: 1, callId: 'c1', name: 'read', arguments: '{}' },
});
const toolResult = (turn) => ({
  type: 'tool/result',
  time: 1200,
  data: { turn, step: 1, message: { source: { callId: 'c1' }, name: 'read', content: 'ok' } },
});
const turnEnd = (turn) => ({ type: 'turn/end', time: 1300, data: { turn } });

test('deriveTurns：工具事件建的 assistant turn 带权威轮号（没有 assistant/message）', () => {
  const turns = deriveTurns([realUser('问题'), toolCall(7), toolResult(7)]);
  const assistant = turns.filter((turn) => turn.role === 'assistant');
  assert.equal(assistant.length, 1);
  assert.equal(assistant[0].turn, 7, '工具块触发的 assistant turn 必须拿到 data.turn');
});

test('deriveTurns：上下文注入后由后续带轮号的事件补齐权威轮号', () => {
  const turns = deriveTurns([realUser('问题'), context('runtime-context'), toolCall(7)]);
  const assistant = turns.filter((turn) => turn.role === 'assistant');
  assert.equal(assistant.length, 1);
  assert.equal(assistant[0].turn, 7, '上下文块所在 turn 不能缺轮号');
});

test('deriveTurns：两轮各自的 assistant turn 不串轮号', () => {
  const turns = deriveTurns([
    realUser('第一轮'), toolCall(7), turnEnd(7),
    realUser('第二轮'), toolCall(8), turnEnd(8),
  ]);
  const rounds = turns.filter((turn) => turn.role === 'assistant').map((turn) => turn.turn);
  assert.deepEqual(rounds, [7, 8], '每轮的 assistant turn 用各自的宿主轮号');
});
