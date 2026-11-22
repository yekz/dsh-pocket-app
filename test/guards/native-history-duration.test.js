// 历史工具时长守卫：事件时间要进 block，Kotlin 不再用当前时间算 0 秒。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = new URL('../../', import.meta.url);
const { deriveTurns } = await import('../../lib/native/history.mjs');
const view = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');

test('历史块带 startMs / endMs', () => {
  const turns = deriveTurns([
    { type: 'tool/call', seq: 1, time: 1000, data: { name: 'bash', callId: 'c1', arguments: { command: 'ls' } } },
    { type: 'tool/result', seq: 2, time: 2500, data: { message: { name: 'bash', toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } },
  ]);
  const b = turns[0].blocks[0];
  assert.equal(b.startMs, 1000, '调用时间进 startMs');
  assert.equal(b.endMs, 2500, '结果时间进 endMs');
});

test('子调用也带起止时间', () => {
  const turns = deriveTurns([
    { type: 'tool/ptc-dispatch-start', seq: 1, time: 100, data: { name: 'edit', subCallId: 's1', parentCallId: 'r1', arguments: { file_path: 'a' } } },
    { type: 'tool/ptc-dispatch', seq: 2, time: 400, data: { name: 'edit', subCallId: 's1', parentCallId: 'r1', content: [] } },
  ]);
  const b = turns[0].blocks[0];
  assert.equal(b.startMs, 100);
  assert.equal(b.endMs, 400);
});

test('Kotlin 用历史时间算时长，不再落 0 秒', () => {
  const start = view.indexOf('private fun addToolRow(');
  const body = view.slice(start, view.indexOf('private fun onFrame(', start));
  assert.match(body, /startMs/, '读历史块起始时间');
  assert.match(body, /endMs/, '读历史块结束时间');
  assert.match(body, /historyDuration|durationFrom/, '用专门的时长函数');
});
