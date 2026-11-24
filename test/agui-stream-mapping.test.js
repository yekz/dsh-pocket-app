// 思考与工具调用流式映射：把 DSH assistant-stream 的 chunk 转成 AG-UI 标准事件。
// 有状态映射器按类型聚合 delta，维持 START/CONTENT/END 顺序，满足 AG-UI 强制边界。

import test from 'node:test';
import assert from 'node:assert/strict';

import { createAssistantStreamMapper } from '../lib/agui.mjs';

const meta = { threadId: 't1', runId: 'r1' };
const types = (events) => events.map((e) => e.type);

// 一段完整流：start → 若干 chunk → end。逐帧喂给 mapper，汇总所有事件。
function feed(mapper, frames) {
  const all = [];
  for (const frame of frames) all.push(...mapper.push(frame));
  return all;
}

test('reasoning-delta 映射成 REASONING_MESSAGE_START/CONTENT，block-end 收口', () => {
  const m = createAssistantStreamMapper(meta);
  const events = feed(m, [
    { type: 'start', attemptId: 's1:1' },
    { type: 'chunk', chunk: { type: 'reasoning-delta', index: 0, text: '我先想想' } },
    { type: 'chunk', chunk: { type: 'reasoning-delta', index: 0, text: '再查一下' } },
    { type: 'chunk', chunk: { type: 'block-end', index: 0, block: { type: 'reasoning', text: '我先想想再查一下' } } },
    { type: 'end' },
  ]);
  assert.deepEqual(types(events), [
    'REASONING_MESSAGE_START',
    'REASONING_MESSAGE_CONTENT',
    'REASONING_MESSAGE_CONTENT',
    'REASONING_MESSAGE_END',
  ]);
  assert.equal(events[0].role, 'reasoning', 'REASONING_MESSAGE_START 必须带 role=reasoning');
  assert.equal(events[0].messageId, events[3].messageId, 'START 与 END 共用同一 messageId');
  assert.deepEqual(events.filter((e) => e.type === 'REASONING_MESSAGE_CONTENT').map((e) => e.delta), ['我先想想', '再查一下']);
  assert.equal(events[0].threadId, 't1');
  assert.equal(events[0].runId, 'r1');
});

test('tool-call-delta 映射成 TOOL_CALL_START/ARGS，block-end 收口，并标记本段有工具调用', () => {
  const m = createAssistantStreamMapper(meta);
  const events = feed(m, [
    { type: 'start', attemptId: 's1:1' },
    { type: 'chunk', chunk: { type: 'tool-call-delta', index: 0, id: 'call-1', name: 'bash', argumentsDelta: '{"command":' } },
    { type: 'chunk', chunk: { type: 'tool-call-delta', index: 0, id: 'call-1', argumentsDelta: '"ls"}' } },
    { type: 'chunk', chunk: { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call-1', name: 'bash', arguments: '{"command":"ls"}' } } },
    { type: 'end' },
  ]);
  assert.deepEqual(types(events), [
    'TOOL_CALL_START',
    'TOOL_CALL_ARGS',
    'TOOL_CALL_ARGS',
    'TOOL_CALL_END',
  ]);
  assert.equal(events[0].toolCallName, 'bash', 'START 要带工具名');
  assert.equal(events[0].toolCallId, events[3].toolCallId, 'START 与 END 共用 toolCallId');
  assert.deepEqual(events.filter((e) => e.type === 'TOOL_CALL_ARGS').map((e) => e.delta), ['{"command":', '"ls"}']);
  assert.equal(m.attemptHadToolCall, true, '本段含工具调用，收尾逻辑据此不 settle');
});

test('text-delta 仍映射成 TEXT_MESSAGE_START/CONTENT/END（无块边界时由 frame end 收口）', () => {
  const m = createAssistantStreamMapper(meta);
  const events = feed(m, [
    { type: 'start', attemptId: 's1:2' },
    { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: '你好' } },
    { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: '世界' } },
    { type: 'end' },
  ]);
  assert.deepEqual(types(events), ['TEXT_MESSAGE_START', 'TEXT_MESSAGE_CONTENT', 'TEXT_MESSAGE_CONTENT', 'TEXT_MESSAGE_END']);
  assert.equal(events[0].role, 'assistant');
  assert.equal(events.filter((e) => e.type === 'TEXT_MESSAGE_CONTENT').map((e) => e.delta).join(''), '你好世界');
  assert.equal(m.attemptHadToolCall, false);
});

test('同一 attempt 内 reasoning + tool-call + text 交错，各自 START/END 成对且 id 独立', () => {
  const m = createAssistantStreamMapper(meta);
  const events = feed(m, [
    { type: 'start', attemptId: 's1:3' },
    { type: 'chunk', chunk: { type: 'reasoning-delta', index: 0, text: '查一下' } },
    { type: 'chunk', chunk: { type: 'block-end', index: 0, block: { type: 'reasoning', text: '查一下' } } },
    { type: 'chunk', chunk: { type: 'tool-call-delta', index: 1, id: 'call-2', name: 'read', argumentsDelta: '{}' } },
    { type: 'chunk', chunk: { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'call-2', name: 'read', arguments: '{}' } } },
    { type: 'chunk', chunk: { type: 'text-delta', index: 2, text: '结果是' } },
    { type: 'chunk', chunk: { type: 'block-end', index: 2, block: { type: 'text', text: '结果是' } } },
    { type: 'end' },
  ]);
  assert.deepEqual(types(events), [
    'REASONING_MESSAGE_START', 'REASONING_MESSAGE_CONTENT', 'REASONING_MESSAGE_END',
    'TOOL_CALL_START', 'TOOL_CALL_ARGS', 'TOOL_CALL_END',
    'TEXT_MESSAGE_START', 'TEXT_MESSAGE_CONTENT', 'TEXT_MESSAGE_END',
  ]);
  const reasonStart = events.find((e) => e.type === 'REASONING_MESSAGE_START');
  const toolStart = events.find((e) => e.type === 'TOOL_CALL_START');
  const textStart = events.find((e) => e.type === 'TEXT_MESSAGE_START');
  assert.ok(reasonStart.messageId && toolStart.toolCallId && textStart.messageId);
  assert.notEqual(reasonStart.messageId, textStart.messageId, 'reasoning 与 text 的 messageId 必须不同');
  assert.ok(toolStart.parentMessageId, '工具调用要带 parentMessageId 关联到所属 assistant 消息');
});

test('多 attempt 间消息 id 不冲突', () => {
  const m = createAssistantStreamMapper(meta);
  const events = feed(m, [
    { type: 'start', attemptId: 's1:1' },
    { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: 'A' } },
    { type: 'end' },
    { type: 'start', attemptId: 's1:2' },
    { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: 'B' } },
    { type: 'end' },
  ]);
  const starts = events.filter((e) => e.type === 'TEXT_MESSAGE_START');
  assert.equal(starts.length, 2);
  assert.notEqual(starts[0].messageId, starts[1].messageId, '不同 attempt 的文本消息 id 必须不同');
});

test('未知 chunk / 空帧 / block-start / finish 不产生事件', () => {
  const m = createAssistantStreamMapper(meta);
  const events = feed(m, [
    null,
    { type: 'mystery' },
    { type: 'chunk', chunk: { type: 'tool-call' } },
    { type: 'chunk', chunk: { type: 'block-start', index: 0, blockType: 'text' } },
    { type: 'chunk', chunk: { type: 'finish', reason: { kind: 'stop' } } },
  ]);
  assert.deepEqual(events, []);
});

test('usage chunk 透传成 USAGE 事件，带归属字段给网页总结卡片喂 token', () => {
  const m = createAssistantStreamMapper({ ...meta, messageId: 'msg-1' });
  const usage = { inputTokens: 120, cacheReadTokens: 30, cacheWriteTokens: 8, outputTokens: 7 };
  const events = feed(m, [
    { type: 'start', attemptId: 's1:1' },
    { type: 'chunk', chunk: { type: 'usage', usage } },
  ]);
  assert.deepEqual(types(events), ['USAGE']);
  assert.deepEqual(events[0].usage, usage, 'usage 原样带出');
  assert.equal(events[0].threadId, 't1');
  assert.equal(events[0].runId, 'r1');
  assert.ok(!('messageId' in events[0]), 'USAGE 不带 messageId：token 属于整轮，不属于某个文本 lane');
});

test('block-end 无前序 delta 时补一条 CONTENT/ARGS 再收口', () => {
  const m = createAssistantStreamMapper(meta);
  const events = feed(m, [
    { type: 'start', attemptId: 's1:1' },
    { type: 'chunk', chunk: { type: 'block-end', index: 0, block: { type: 'text', text: '仅块结束' } } },
    { type: 'chunk', chunk: { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'c', name: 'x', arguments: '{}' } } },
    { type: 'end' },
  ]);
  assert.deepEqual(types(events), [
    'TEXT_MESSAGE_START', 'TEXT_MESSAGE_CONTENT', 'TEXT_MESSAGE_END',
    'TOOL_CALL_START', 'TOOL_CALL_ARGS', 'TOOL_CALL_END',
  ]);
});

test('同一 attempt 内多个同类块各用唯一 id（text→tool→text 不复用 messageId）', () => {
  const m = createAssistantStreamMapper(meta);
  const events = feed(m, [
    { type: 'start', attemptId: 's1:1' },
    { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: '前' } },
    { type: 'chunk', chunk: { type: 'block-end', index: 0, block: { type: 'text', text: '前' } } },
    { type: 'chunk', chunk: { type: 'tool-call-delta', index: 1, id: 'c', name: 'x', argumentsDelta: '{}' } },
    { type: 'chunk', chunk: { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'c', name: 'x', arguments: '{}' } } },
    { type: 'chunk', chunk: { type: 'text-delta', index: 2, text: '后' } },
    { type: 'chunk', chunk: { type: 'block-end', index: 2, block: { type: 'text', text: '后' } } },
    { type: 'end' },
  ]);
  const starts = events.filter((e) => e.type === 'TEXT_MESSAGE_START');
  const ends = events.filter((e) => e.type === 'TEXT_MESSAGE_END');
  assert.equal(starts.length, 2);
  assert.notEqual(starts[0].messageId, starts[1].messageId, '同 attempt 两段文本必须不同 id');
  assert.deepEqual(ends.map((e) => e.messageId), starts.map((e) => e.messageId), '每段 START/END 各自配对');
});

