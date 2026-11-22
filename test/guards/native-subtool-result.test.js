// 子调用结果守卫：ptc-dispatch 必须把输出 / 错误 / diff 回填到子块，否则子命令只画一行空壳。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = new URL('../../', import.meta.url);
const { deriveTurns } = await import('../../lib/native/history.mjs');

test('子调用结果回填输出与错误', () => {
  const turns = deriveTurns([
    { type: 'tool/ptc-dispatch-start', data: { name: 'bash', arguments: { command: 'ls' }, subCallId: 'sub-1', parentCallId: 'root-1' } },
    { type: 'tool/ptc-dispatch', data: { name: 'bash', subCallId: 'sub-1', parentCallId: 'root-1', isError: false, content: [{ type: 'text', text: 'a.txt' }] } },
  ]);
  const sub = turns[0].blocks[0];
  assert.equal(sub.output, 'a.txt', '子调用要有输出正文');
});

test('子调用编辑回填 diff，不塞给父 run_code', () => {
  const turns = deriveTurns([
    { type: 'assistant/message', data: { message: { content: [{ type: 'tool-call', id: 'root-1', name: 'run_code', arguments: '{"code":"x"}' }] } } },
    { type: 'tool/ptc-dispatch-start', data: { name: 'edit', arguments: { file_path: 'a.txt', old_string: 'a', new_string: 'b' }, subCallId: 'sub-1', parentCallId: 'root-1' } },
    { type: 'tool/ptc-dispatch', data: { name: 'edit', subCallId: 'sub-1', parentCallId: 'root-1', isError: false, content: [], meta: { diffs: [{ oldText: 'a', newText: 'b' }] } } },
  ]);
  const root = turns[0].blocks[0];
  const sub = turns[0].blocks[1];
  assert.ok(sub.diff && sub.diff.includes('+b'), '子编辑要有自己的 diff');
  assert.ok(!root.diff, 'diff 不能塞进父 run_code 把代码卡变 diff 卡');
});

test('子调用错误回填 error', () => {
  const turns = deriveTurns([
    { type: 'tool/ptc-dispatch-start', data: { name: 'grep', arguments: { pattern: 'x' }, subCallId: 'sub-1', parentCallId: 'root-1' } },
    { type: 'tool/ptc-dispatch', data: { name: 'grep', subCallId: 'sub-1', parentCallId: 'root-1', isError: true, content: [{ type: 'text', text: 'no match' }] } },
  ]);
  assert.equal(turns[0].blocks[0].error, 'no match', '子调用错误要写进 error');
});
