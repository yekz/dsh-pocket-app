// 历史工具时长守卫：事件时间要进 block，Kotlin 不再用当前时间算 0 秒。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';
const root = new URL('../../', import.meta.url);
const { deriveTurns } = await import('../../lib/native/history.mjs');
const view = nativeSource();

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

test('插件用 job 计时算工具耗时，不用 step 区间', () => {
  const src = readFileSync(new URL('../../lib/native/history.mjs', import.meta.url), 'utf8');
  assert.match(src, /job\/registered/, '认 job 起点');
  assert.match(src, /job\/settled/, '认 job 终点');
  assert.doesNotMatch(src, /stepDurationByKey/, 'step 区间含推理时间，不能当工具耗时');
  assert.match(src, /MAX_TOOL_GAP_MS/, '长间隔阈值要是具名常量');
  assert.match(src, /endMsFor\(/, '结果事件时间不能直接当耗时终点');
  assert.match(src, /durationVersion/, '时长口径版本随回包下发');
});

test('Kotlin 用历史时间算时长，不再落 0 秒', () => {
  const start = view.indexOf('private fun addToolRow(');
  const body = view.slice(start, view.indexOf('private fun onFrame(', start));
  assert.match(body, /startMs/, '读历史块起始时间');
  assert.match(body, /endMs/, '读历史块结束时间');
  assert.match(body, /historyDuration|durationFrom/, '用专门的时长函数');
});

test('历史行时长只用事件终点，不回落到 lastFrameMs', () => {
  const model = readFileSync(new URL('../../app/src-tauri/android/native/ChatTurnModel.kt', import.meta.url), 'utf8');
  const rowBody = model.slice(model.indexOf('internal class Row('), model.indexOf('internal class Turn('));
  assert.match(rowBody, /var isHistory: Boolean = false/, 'Row 要区分历史行与实时行');
  assert.match(rowBody, /var endedAt: Long = 0L/, 'Row 要带历史事件终点');

  const finishStart = view.indexOf('private fun finishRow(');
  const finishBody = view.slice(finishStart, view.indexOf('\n  }', finishStart));
  assert.match(finishBody, /if \(row\.dur\.text\.isNullOrEmpty\(\) && !row\.isHistory\)/,
    '历史行不得走 live 计时回填');
  assert.match(finishBody, /historyDuration\(row\.startedAt, row\.endedAt\)/,
    '历史行的空时长仍从事件终点算');

  const addStart = view.indexOf('private fun addToolRow(');
  const addBody = view.slice(addStart, view.indexOf('private fun onFrame(', addStart));
  assert.match(addBody, /row\.isHistory = true/, '历史工具行要标记来源');
  assert.match(addBody, /row\.endedAt = endMs/, '历史事件终点要写进 Row');
});
