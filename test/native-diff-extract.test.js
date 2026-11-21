// 原生历史回放：从 tool/ptc-dispatch 的 meta.diffs[].{oldText,newText} 生成 unified diff。
// 回归背景：edit 的 diff 藏在 ptc-dispatch.meta.diffs（复数），旧 deriveTurns 只认
// tool/result.meta.diff（单数），导致编辑卡永远显示 JSON 入参而不是 diff。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { deriveTurns, diffFromTexts } from '../lib/native/history.mjs';

test('diffFromTexts：相同文本无增删行', () => {
  assert.equal(diffFromTexts('a\nb', 'a\nb'), '');
});

test('diffFromTexts：新增行以 + 开头、删除行以 - 开头', () => {
  const diff = diffFromTexts('a\nb', 'a\nc\nd');
  assert.match(diff, /-b/);
  assert.match(diff, /\+c/);
  assert.match(diff, /\+d/);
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
