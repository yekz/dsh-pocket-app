// 历史回放前端纯函数：从 AG-UI SSE 流里解析 MESSAGES_SNAPSHOT 的 messages。
// 不依赖浏览器与投影结构，node:test 直接测。

import test from 'node:test';
import assert from 'node:assert/strict';

import { parseMessagesSnapshot } from '../app/src/history.js';

test('parseMessagesSnapshot 从 SSE 流里取出 MESSAGES_SNAPSHOT 的 messages', () => {
  const sse = [
    'retry: 3000',
    '',
    'event: RUN_STARTED',
    'data: {"type":"RUN_STARTED","threadId":"t1","runId":"r1"}',
    '',
    'event: MESSAGES_SNAPSHOT',
    'data: {"type":"MESSAGES_SNAPSHOT","threadId":"t1","messages":[{"id":"h1","role":"user","content":"历史问题"},{"id":"h2","role":"assistant","content":"历史回答"}]}',
    '',
    'event: RUN_FINISHED',
    'data: {"type":"RUN_FINISHED","threadId":"t1","runId":"r1"}',
    '',
  ].join('\n');
  assert.deepEqual(parseMessagesSnapshot(sse), [
    { id: 'h1', role: 'user', content: '历史问题' },
    { id: 'h2', role: 'assistant', content: '历史回答' },
  ]);
});

test('data 是多行 JSON 拼起来也认（AG-UI 单事件一般一行，容错）', () => {
  const sse = 'data: {"type":"MESSAGES_SNAPSHOT",\ndata: "messages":[{"id":"h1","role":"user","content":"x"}]}\n\n';
  assert.deepEqual(parseMessagesSnapshot(sse), [{ id: 'h1', role: 'user', content: 'x' }]);
});

test('没有 MESSAGES_SNAPSHOT 或非法 JSON 时返回空数组，不抛错', () => {
  assert.deepEqual(parseMessagesSnapshot('event: RUN_STARTED\ndata: {"type":"RUN_STARTED"}\n\n'), []);
  assert.deepEqual(parseMessagesSnapshot('data: {not json\n\n'), []);
  assert.deepEqual(parseMessagesSnapshot(''), []);
  assert.deepEqual(parseMessagesSnapshot(null), []);
});

test('MESSAGES_SNAPSHOT 但 messages 非数组时返回空数组', () => {
  const sse = 'data: {"type":"MESSAGES_SNAPSHOT","messages":"oops"}\n\n';
  assert.deepEqual(parseMessagesSnapshot(sse), []);
});
