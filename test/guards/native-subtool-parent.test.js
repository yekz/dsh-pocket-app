// 历史子调用守卫：write/edit/read/命令等 PTC 子调用按 parentCallId 认，不能只看 kind=sub。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';
const root = new URL('../../', import.meta.url);
const view = nativeSource();

function bodyOf(signature) {
  const start = view.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数：' + signature);
  const open = view.indexOf('{', start + signature.length);
  let depth = 0;
  for (let i = open; i < view.length; i += 1) {
    if (view[i] === '{') depth += 1;
    else if (view[i] === '}') {
      depth -= 1;
      if (depth === 0) return view.slice(open, i + 1);
    }
  }
  throw new Error('函数没有闭合：' + signature);
}

test('带 parentCallId 的历史块按子工具缩进渲染', () => {
  const body = bodyOf('private fun buildActivityRows(');
  assert.match(body, /jstr\(b, "parentCallId"\)\.isNotEmpty\(\)/, '先按 parentCallId 判子调用');
  assert.match(body, /addToolRow\(turn, b, host, lastToolRows, callIdRows, indent = true(?:, tailPending = pending)?\)/, '子调用要缩进');
  assert.match(body, /continue/, '命中后不再落进顶层 kind 分派');
});

test('派生历史给 write 子调用带上 parentCallId 与编辑类别', async () => {
  const { deriveTurns } = await import('../../lib/native/history.mjs');
  const turns = deriveTurns([
    { type: 'assistant/message', data: { message: { content: [{ type: 'tool-call', id: 'root-1', name: 'run_code', arguments: '{"code":"x"}' }] } } },
    { type: 'tool/ptc-dispatch-start', data: { name: 'write', arguments: '{"file_path":"a.txt","content":"x"}', subCallId: 'sub-1', parentCallId: 'root-1' } },
  ]);
  const sub = turns[0].blocks[1];
  assert.equal(sub.parentCallId, 'root-1', '子调用必须带父 callId');
  assert.equal(sub.kind, 'edit', 'write 保留编辑类别以拿到 diff 渲染');
});
