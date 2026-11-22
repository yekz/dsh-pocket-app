// 原生聊天页协议：帧封装、四项指标、五类活动行、历史派生。
// 红测试先行（铁律 2）：先写当前会失败的用例，再实现 lib/native/* 转绿。

import test from 'node:test';
import assert from 'node:assert/strict';

import { wrapEvent, frameText, MAX_NATIVE_FRAME_BYTES } from '../lib/native/frames.mjs';
import { tokPerSecond, cacheHitRate, contextUsage, contextRemaining } from '../lib/native/stats.mjs';
import { STEP_KINDS, normalizeStepKind, foldSteps } from '../lib/native/steps.mjs';
import { deriveHistory } from '../lib/native/history.mjs';

test('帧封装保留思考正文、工具参数、工具结果与 diff 全量明细', () => {
  const event = {
    type: 'assistant/message',
    data: {
      stream: [{ type: 'reasoning-delta', text: '先查设备' }],
      usage: { inputTokens: 10, outputTokens: 20 },
    },
    meta: { diff: '+ new\n- old' },
  };
  const frame = wrapEvent(event, { sessionId: 's-1', seq: 7, time: 1000 });
  assert.deepEqual(frame.event, event);
  assert.equal(frame.truncated, false);
  assert.equal(frame.seq, 7);
});

test('帧超过 256 KiB 时截断并置 truncated，不携带原明细', () => {
  const event = { type: 'tool/result', data: { output: 'x'.repeat(MAX_NATIVE_FRAME_BYTES + 100) } };
  const frame = wrapEvent(event, { sessionId: 's-1', seq: 1, time: 0 });
  assert.equal(frame.truncated, true);
  assert.equal(frame.event.type, 'tool/result');
  assert.equal(frame.event.data?.output, undefined);
});

test('frameText 输出 SSE event/data 双行且以空行结尾', () => {
  const text = frameText({ type: 'session/event', seq: 2, event: { type: 'x' } });
  assert.match(text, /^event: session\/event\ndata: /);
  assert.match(text, /\n\n$/);
});

test('tok/s 用投影的 decodeTokens 除以 decodeMs', () => {
  assert.equal(tokPerSecond({ sessionStats: { decodeTokens: 18300, decodeMs: 100000 } }), 183);
});

test('tok/s 在没有解码样本时返回零，不产生 Infinity', () => {
  assert.equal(tokPerSecond({ sessionStats: { decodeTokens: 340, decodeMs: 0 } }), 0);
  assert.equal(tokPerSecond({}), 0);
});

test('缓存命中按 cacheRead / (uncachedInput + cacheRead + cacheWrite)', () => {
  const hit = cacheHitRate({ tokenUsage: { uncachedInputTokens: 120, cacheReadTokens: 9000, cacheWriteTokens: 80 } });
  assert.equal(hit, 0.98, '9000/9200 按整百分点折算后是 98%');
  assert.equal(cacheHitRate({ tokenUsage: { uncachedInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } }), 0);
});

test('上下文占用按已用 token 除以窗口，上限 1', () => {
  const usage = contextUsage({ contextPressure: { contextWindow: 1000, pressureTokens: 1200 } });
  assert.equal(usage, 1);
});

test('上下文占用在窗口未知时返回零', () => {
  assert.equal(contextUsage({ contextPressure: { pressureTokens: 100 } }), 0);
});

test('窗口余量为窗口减去已占用且不为负', () => {
  assert.equal(contextRemaining({ contextPressure: { contextWindow: 1000, pressureTokens: 300 } }), 700);
  assert.equal(contextRemaining({ contextPressure: { contextWindow: 1000, pressureTokens: 1200 } }), 0);
});

test('五类活动行种类固定为思考、工具、编辑、读取、代码', () => {
  assert.deepEqual(STEP_KINDS, ['thought', 'tool', 'edit', 'read', 'code']);
});

test('未知活动类型归一到工具', () => {
  assert.equal(normalizeStepKind('reasoning'), 'thought');
  assert.equal(normalizeStepKind('tool_call'), 'tool');
  assert.equal(normalizeStepKind('edit_file'), 'edit');
  assert.equal(normalizeStepKind('read_file'), 'read');
  assert.equal(normalizeStepKind('code'), 'code');
  assert.equal(normalizeStepKind('some-new-kind'), 'tool');
});

test('活动行 START 到 CONTENT 到 END 聚合成一行并拼接正文', () => {
  const rows = foldSteps([
    { id: 'a', phase: 'start', kind: 'thought', name: '' },
    { id: 'a', phase: 'content', kind: 'thought', text: '先查' },
    { id: 'a', phase: 'content', kind: 'thought', text: '设备' },
    { id: 'a', phase: 'end', kind: 'thought' },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'thought');
  assert.equal(rows[0].text, '先查设备');
});

test('历史派生把 assistant/message 的 stream 拆成思考块与正文块', () => {
  const blocks = deriveHistory([
    { type: 'assistant/message', data: { turn: 3, step: 2, stream: [
      { type: 'reasoning-delta', text: '推理中' },
      { type: 'text-delta', text: '回答' },
    ] } },
  ]);
  const kinds = blocks.map((b) => b.kind);
  assert.deepEqual(kinds, ['thought', 'text']);
  assert.equal(blocks[0].text, '推理中');
  assert.equal(blocks[1].text, '回答');
});

test('历史派生把 tool/result 变成工具块并保留 diff 全量', () => {
  const blocks = deriveHistory([
    { type: 'tool/result', data: { turn: 3, step: 2, message: { name: 'fs_edit' }, meta: { diff: '+a\n-b' } } },
  ]);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].kind, 'tool');
  assert.equal(blocks[0].diff, '+a\n-b');
});

// ---- 薄 SSE handler（P1 剩余部分）----
test('createNativeStream 的 handleRequest 写 SSE 头并回放 Last-Event-ID 之后的帧', async () => {
  const { createNativeStream, NATIVE_STREAM_PATH } = await import('../lib/native/stream.mjs');
  const { EventEmitter } = await import('node:events');
  const hub = createNativeStream({ heartbeatMs: 60000, replayLimit: 8 });
  assert.equal(NATIVE_STREAM_PATH, '/__dsh-pocket/native/stream');

  hub.push({ id: 's-1' }, { type: 'x', data: { n: 1 } });
  hub.push({ id: 's-1' }, { type: 'x', data: { n: 2 } });

  const req = new EventEmitter();
  req.url = NATIVE_STREAM_PATH + '?lastEventId=1';
  const res = new EventEmitter();
  const headers = [];
  const writes = [];
  res.writeHead = (...a) => headers.push(a);
  res.write = (s) => { writes.push(String(s)); return true; };
  res.end = () => {};

  hub.handleRequest(req, res);
  assert.equal(headers[0][0], 200);
  assert.match(headers[0][1]['content-type'], /text\/event-stream/);
  const joined = writes.join('');
  assert.match(joined, /^retry: 3000\n\n/);
  assert.match(joined, /\"n\":2/);
  assert.doesNotMatch(joined, /\"n\":1/);
  hub.stop();
});

test('createNativeStream 的 push 广播帧且 seq 递增', async () => {
  const { createNativeStream } = await import('../lib/native/stream.mjs');
  const { EventEmitter } = await import('node:events');
  const hub = createNativeStream({ heartbeatMs: 60000 });
  const req = new EventEmitter();
  req.url = '/__dsh-pocket/native/stream';
  const res = new EventEmitter();
  const writes = [];
  res.writeHead = () => {};
  res.write = (s) => { writes.push(String(s)); return true; };
  res.end = () => {};
  hub.handleRequest(req, res);
  hub.push({ id: 's-1' }, { type: 'a' });
  hub.push({ id: 's-1' }, { type: 'b' });
  const frames = writes.join('').split('\n\n').filter((s) => s.includes('"seq"'));
  assert.equal(frames.length, 2);
  assert.match(frames[0], /\"seq\":1/);
  assert.match(frames[1], /\"seq\":2/);
  hub.stop();
});
