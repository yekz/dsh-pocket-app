// 历史回放去重（先红）：宿主同一工具调用可能既写 assistant/message 的 tool-call part，
// 又写独立的 tool/call 事件，顺序不固定。两个都建块就会在消息区看到
// 「父工具一次 + 子工具一次 + 又一遍父工具」，标题串成「代码 代码 写入 写入」。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { deriveTurns } from '../lib/native/history.mjs';

const part = (id, name) => ({
  type: 'assistant/message',
  data: {
    turn: 1,
    step: 1,
    message: { content: [{ type: 'tool-call', id, name, arguments: '{}' }] },
  },
});

const call = (id, name) => ({
  type: 'tool/call',
  data: { turn: 1, step: 1, callId: id, name, arguments: '{}' },
});

for (const [label, events] of [
  ['tool-call part 先到', [part('c1', 'run_code'), call('c1', 'run_code')]],
  ['tool/call 事件先到', [call('c1', 'run_code'), part('c1', 'run_code')]],
]) {
  test(label + '时同一 callId 只画一张卡', () => {
    const blocks = deriveTurns(events)[0].blocks.filter((b) => b.callId === 'c1');
    assert.equal(blocks.length, 1, '两种落盘顺序都不能把父工具画两遍');
    assert.equal(blocks[0].name, 'run_code', '留下的那张卡带正确工具名');
  });
}

test('两个不同 callId 仍是两张卡，不能误合并', () => {
  const blocks = deriveTurns([
    call('c1', 'run_code'), call('c2', 'write'), part('c1', 'run_code'), part('c2', 'write'),
  ])[0].blocks.filter((b) => b.callId === 'c1' || b.callId === 'c2');
  assert.deepEqual(
    blocks.map((b) => b.callId).sort(), ['c1', 'c2'],
    '去重只按同一个 callId，不把不同调用并掉',
  );
});
