// 原生历史回放：从 tool/ptc-dispatch 的 meta.diffs[].{oldText,newText} 生成 unified diff。
// 回归背景：edit 的 diff 藏在 ptc-dispatch.meta.diffs（复数），旧 deriveTurns 只认
// tool/result.meta.diff（单数），导致编辑卡永远显示 JSON 入参而不是 diff。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { deriveTurns, diffFromTexts, diffFromArgs } from '../lib/native/history.mjs';

test('diffFromArgs：edit 的 old_string/new_string 生成 diff（真实参数形状）', () => {
  const args = JSON.stringify({ file_path: 'a.js', old_string: 'const a = 1;\nconst b = 2;', new_string: 'const a = 1;\nconst b = 3;' });
  const diff = diffFromArgs(args);
  assert.match(diff, /-const b = 2;/);
  assert.match(diff, /\+const b = 3;/);
});

test('diffFromArgs：单行改动也生成 -/+ 两行', () => {
  const diff = diffFromArgs(JSON.stringify({ file_path: 'a.js', old_string: 'foo', new_string: 'bar' }));
  assert.match(diff, /^@@ /, '带 hunk 头');
  assert.ok(diff.includes('-foo\n+bar'));
});

test('diffFromArgs：write 的 content 视为整文件新增', () => {
  const diff = diffFromArgs(JSON.stringify({ file_path: 'a.js', content: 'line1\nline2' }));
  assert.match(diff, /^@@ /, '带 hunk 头');
  assert.ok(diff.includes('+line1\n+line2'));
});

test('diffFromTexts：相同文本无增删行', () => {
  assert.equal(diffFromTexts('a\nb', 'a\nb'), '');
});

test('diffFromTexts：新增行以 + 开头、删除行以 - 开头', () => {
  const diff = diffFromTexts('a\nb', 'a\nc\nd');
  assert.match(diff, /-b/);
  assert.match(diff, /\+c/);
  assert.match(diff, /\+d/);
});

test('deriveTurns：ptc-dispatch 子调用 edit 的 arguments 生成 diff 块（真实结构）', () => {
  const turns = deriveTurns([
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '改文件' }] } },
    { type: 'tool/call', data: { callId: 'run-1', name: 'run_code', arguments: '{"code":"..."}' } },
    {
      type: 'tool/ptc-dispatch-start',
      data: {
        name: 'edit', subCallId: 'run-1:ptc:1', parentCallId: 'run-1',
        arguments: JSON.stringify({ file_path: 'a.js', old_string: 'foo\nbar', new_string: 'foo\nbaz' }),
      },
    },
  ]);
  const edit = turns[1].blocks.find((b) => b.kind === 'edit');
  assert.ok(edit, 'edit 子调用应生成 edit 块');
  assert.match(edit.diff ?? '', /-bar/);
  assert.match(edit.diff ?? '', /\+baz/);
});

test('deriveTurns：独立 tool/call 事件的 diff 也能回填（无 assistant tool-call part）', () => {
  // 真实数据里工具调用既有 assistant/message.content 的 tool-call part，也有独立的
  // tool/call 事件；ptc-dispatch 的 parentCallId 对应的是 tool/call.callId。
  const turns = deriveTurns([
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '写文件' }] } },
    { type: 'tool/call', data: { callId: 'c-1', name: 'write', arguments: '{"file_path":"a.js"}' } },
    {
      type: 'tool/ptc-dispatch',
      data: {
        parentCallId: 'c-1', rootCallId: 'c-1', name: 'write',
        meta: { diffs: [{ oldText: 'a\nb', newText: 'a\nc' }] },
      },
    },
  ]);
  const edit = turns[1].blocks.find((b) => b.kind === 'edit' || b.name === 'write');
  assert.ok(edit, '应有写文件工具块');
  assert.match(edit.diff ?? '', /-b/, 'diff 含删除行');
  assert.match(edit.diff ?? '', /\+c/, 'diff 含新增行');
});

test('deriveTurns：ptc-dispatch 的 meta.diffs 回填到 edit 卡的 diff 字段', () => {
  const turns = deriveTurns([
    {
      type: 'user/message',
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '改文件' }] },
    },
    {
      type: 'assistant/message',
      data: {
        message: {
          content: [{ type: 'tool-call', id: 'call-1', name: 'edit', arguments: '{"file_path":"a.js"}' }],
        },
      },
    },
    {
      type: 'tool/ptc-dispatch',
      data: {
        subCallId: 'call-1:ptc:1',
        parentCallId: 'call-1',
        name: 'edit',
        meta: {
          diffs: [{ path: 'a.js', oldText: 'const a = 1;\nconst b = 2;', newText: 'const a = 1;\nconst b = 3;' }],
        },
      },
    },
  ]);
  const edit = turns[1].blocks.find((b) => b.kind === 'edit');
  assert.ok(edit, '应有 edit 块');
  assert.match(edit.diff ?? '', /-const b = 2;/, 'diff 含删除行');
  assert.match(edit.diff ?? '', /\+const b = 3;/, 'diff 含新增行');
});
