// 原生任务通知：子智能体完成与来信在聊天页画成独立任务卡，不再混进上下文注入行。
// 数据口径由 lib/native/history.mjs 的 deriveTurns 决定，Kotlin 接线由守卫文件钉住。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { deriveTurns } from '../lib/native/history.mjs';

const settledEvent = (text = '清理完成，未闭合项 0。') => ({
  type: 'user/message',
  time: 100,
  data: {
    role: 'user',
    source: {
      kind: 'subagent-settled',
      form: 'notice',
      summary: 'Background subagent audit-server finished and will do no further work unless you send it more.',
      stopReason: 'completed',
      senderSessionId: 'sub-1',
    },
    content: [
      { type: 'text', text: 'Background subagent audit-server finished and will do no further work unless you send it more.' },
      { type: 'text', text: 'Its closing message:' },
      { type: 'text', text },
    ],
  },
});

const relayEvent = (text = 'cleanup-design 实施完成。') => ({
  type: 'user/message',
  time: 200,
  data: {
    role: 'user',
    source: { kind: 'agent-message', form: 'relay', senderSessionId: 'sub-2' },
    content: [
      { type: 'text', text: 'Agent audit-misc sent a message: ' },
      { type: 'text', text },
    ],
  },
});

test('子智能体完成通知 → 独立 notice 块，标题与副标题用中文', () => {
  const turns = deriveTurns([settledEvent()]);
  const block = turns[0].blocks.find((item) => item.kind === 'notice');
  assert.ok(block, '完成通知必须是 notice 块，不退化成 context');
  assert.equal(block.name, '子智能体已完成任务');
  assert.equal(block.subtitle, '已完成');
});

test('子智能体完成通知 → 正文只留 closing message，不含英文摘要与标记行', () => {
  const turns = deriveTurns([settledEvent('服务端域最终回报已收到。')]);
  const block = turns[0].blocks.find((item) => item.kind === 'notice');
  assert.equal(block.text.trim(), '服务端域最终回报已收到。');
  assert.doesNotMatch(block.text, /Background subagent/);
  assert.doesNotMatch(block.text, /Its closing message/);
});

test('子智能体来信 → 独立 notice 块，正文去掉英文转发前缀', () => {
  const turns = deriveTurns([relayEvent('收到设计域回报。')]);
  const block = turns[0].blocks.find((item) => item.kind === 'notice');
  assert.ok(block, '来信必须是 notice 块');
  assert.equal(block.name, '收到任务消息');
  assert.equal(block.subtitle, '子智能体来信');
  assert.equal(block.text.trim(), '收到设计域回报。');
  assert.doesNotMatch(block.text, /sent a message/);
});

test('其它 form 的通知仍走 context，不被误认成任务卡', () => {
  const turns = deriveTurns([{
    type: 'user/message',
    time: 300,
    data: {
      source: { kind: 'tool-jobs', form: 'notice' },
      content: [{ type: 'text', text: '后台作业进度' }],
    },
  }]);
  const block = turns[0].blocks.find((item) => item.kind === 'context');
  assert.equal(block?.name, 'tool-jobs', '任务卡只认固定的 kind 与 form 组合');
  assert.equal(turns[0].blocks.some((item) => item.kind === 'notice'), false);
});
