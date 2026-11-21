// 原生历史回放：同一轮思考合并、工具调用按 callId 与结果合并。
// 红测试先行（铁律 2）：先写当前会失败的用例，再改 lib/native/history.mjs 转绿。
// 回归背景：ab13cdde 会话末轮 7 段 reasoning 被拆成 7 行 24 字预览，
// 18 次 tool-call + 18 条 tool/result 被拆成 36 张卡，点开详情还空白。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { deriveTurns } from '../lib/native/history.mjs';

const userEvent = (text = '问题') => ({
  type: 'user/message',
  data: { source: { kind: 'user' }, content: [{ type: 'text', text }] },
});

test('同一 assistant 轮次的多段 reasoning 合并为一个 thought block，正文按序拼接', () => {
  const turns = deriveTurns([
    userEvent(),
    {
      type: 'assistant/message',
      data: {
        message: { content: [{ type: 'reasoning', text: '第一段。' }, { type: 'text', text: '回答。' }] },
      },
    },
    {
      type: 'assistant/message',
      data: {
        message: { content: [{ type: 'tool-call', id: 'c1', name: 'bash', arguments: '{}' }] },
      },
    },
    {
      type: 'assistant/message',
      data: {
        message: { content: [{ type: 'reasoning', text: '第二段。' }] },
      },
    },
  ]);
  const assistant = turns.find((t) => t.role === 'assistant');
  assert.ok(assistant, '应有一条 assistant 轮次');
  const thoughts = assistant.blocks.filter((b) => b.kind === 'thought');
  assert.equal(thoughts.length, 1, '多段 reasoning 必须合并成一块，不能一段一行');
  assert.equal(thoughts[0].text, '第一段。第二段。', '合并后正文按原始顺序拼接');
  assert.equal(assistant.thoughts, 2, '思考次数仍是原始段数，不能被合并数覆盖');
  assert.equal(assistant.blocks.filter((b) => b.kind !== 'text' && b.kind !== 'thought').length, 1,
    '跨多个 assistant/message 的 tool-call 也不能被拆散或丢失');
});

test('tool-call 与 tool/result 按 callId 合并成一张工具卡，保留名字/入参/输出/错误/diff', () => {
  const turns = deriveTurns([
    userEvent('跑一下'),
    {
      type: 'assistant/message',
      data: {
        message: {
          content: [{ type: 'tool-call', id: 'call-1', name: 'edit_file', arguments: '{"path":"a"}' }],
        },
      },
    },
    {
      type: 'tool/result',
      data: {
        message: {
          name: 'edit_file',
          toolCallId: 'call-1',
          content: [{ type: 'text', text: 'done' }],
        },
        meta: { diff: '+a\n-b' },
        error: '',
      },
    },
  ]);
  const assistant = turns.find((t) => t.role === 'assistant');
  const tools = assistant.blocks.filter((b) => b.kind !== 'text' && b.kind !== 'thought');
  assert.equal(tools.length, 1, '调用与结果必须合并，不能拆成两张卡');
  assert.equal(tools[0].name, 'edit_file', '合并后保留工具名');
  assert.equal(tools[0].kind, 'edit', '工具调用用 kindOfName 分类，不能退化成 tool');
  assert.equal(tools[0].text, '{"path":"a"}', '合并后保留入参');
  assert.equal(tools[0].output, 'done', '合并后保留输出');
  assert.equal(tools[0].diff, '+a\n-b', '合并后保留 diff');
});

test('无入参的 tool/result 也用 kindOfName 分类，不硬编码成 tool', () => {
  const turns = deriveTurns([
    {
      type: 'tool/result',
      data: { message: { name: 'read_file', content: [{ type: 'text', text: 'x' }] } },
    },
  ]);
  assert.equal(turns[0].blocks[0].kind, 'read', 'read_file 应归到读取类');
});

test('孤立 tool/result 没有调用方时单独成块，不丢渲染', () => {
  const turns = deriveTurns([
    {
      type: 'tool/result',
      data: { message: { name: 'run_code', content: [{ type: 'text', text: 'ok' }] } },
    },
  ]);
  const tools = turns[0].blocks.filter((b) => b.kind !== 'text' && b.kind !== 'thought');
  assert.equal(tools.length, 1);
  assert.equal(tools[0].output, 'ok');
});
