// 原生上下文注入：历史回放对齐网页版，逐条显示所有非 user 来源。
// 网页版把每条非 user 的 user/message 投影成独立上下文行；App 不能再只认 runtime-context。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { deriveTurns } from '../lib/native/history.mjs';

const contextEvent = (kind, { time = 1, sections, text = 'content' } = {}) => ({
  type: 'user/message',
  time,
  data: {
    source: { kind, ...(sections ? { form: 'snapshot', sections } : {}) },
    content: [{ type: 'text', text }],
  },
});

test('历史逐条显示四种上下文注入，不把非 user 来源丢掉', () => {
  const turns = deriveTurns([
    contextEvent('agent-instructions', { text: 'AGENTS.md 内容' }),
    contextEvent('runtime-context', {
      sections: [
        { name: 'working-directory:current', text: '项目目录' },
        { name: 'runtime-context', text: '运行事实' },
      ],
      text: 'snapshot',
    }),
    contextEvent('skill-catalog', { text: '技能清单' }),
    contextEvent('time-context', { text: '时间采样' }),
  ]);
  const contexts = turns[0].blocks.filter((block) => block.kind === 'context');
  assert.equal(contexts.length, 4, '四类注入各成一行');
  assert.deepEqual(contexts.map((block) => block.name), [
    'agent-instructions',
    'runtime-context',
    'skill-catalog',
    'time-context',
  ], '标题取 source.kind，不拿首个 section 名冒充来源');
  assert.match(contexts[1].text, /working-directory:current/, 'runtime-context 仍保留完整 sections');
  assert.match(contexts[1].text, /运行事实/, 'runtime-context 第二个 section 不丢');
  assert.equal(contexts[2].text, '技能清单', '其他来源保留模型可见正文');
});

test('未知上下文来源仍有 context 行，不会从历史里消失', () => {
  const turns = deriveTurns([contextEvent('future-context', { text: '新来源' })]);
  const block = turns[0].blocks.find((item) => item.kind === 'context');
  assert.equal(block?.name, 'future-context', '未知 kind 用自身作标题');
  assert.equal(block?.text, '新来源', '未知 kind 的正文照常显示');
});
