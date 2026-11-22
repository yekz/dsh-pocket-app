// 原生聊天 diff 的专业化渲染契约（测试先行）。
// 旧实现按位置逐行对比：插入一行会把后面的每一行都误报成删除+新增。
// 这里钉住 LCS 对齐、unified hunk 与上下文行，渲染层才能画行底色与词级高亮。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { diffLines, unifiedDiff } from '../lib/native/diff.mjs';
import { diffFromTexts, diffFromArgs } from '../lib/native/history.mjs';

test('diffLines：插入行不把后续相同行误报成删除', () => {
  assert.deepEqual(diffLines('a\nb\nc', 'a\nx\nb\nc'), [
    { kind: 'equal', text: 'a' },
    { kind: 'add', text: 'x' },
    { kind: 'equal', text: 'b' },
    { kind: 'equal', text: 'c' },
  ]);
});

test('diffLines：删除行后保持剩余行对齐', () => {
  assert.deepEqual(diffLines('a\nb\nc', 'a\nc'), [
    { kind: 'equal', text: 'a' },
    { kind: 'del', text: 'b' },
    { kind: 'equal', text: 'c' },
  ]);
});

test('unifiedDiff：单行改动输出 hunk 头与上下文行', () => {
  assert.equal(unifiedDiff('a\nb\nc', 'a\nB\nc'), '@@ -1,3 +1,3 @@\n a\n-b\n+B\n c');
});

test('unifiedDiff：相距较远的两处改动分成两个 hunk', () => {
  const oldText = Array.from({ length: 10 }, (_, i) => 'L' + (i + 1)).join('\n');
  const lines = oldText.split('\n');
  lines[1] = 'CHANGED2';
  lines[8] = 'CHANGED9';
  const text = unifiedDiff(oldText, lines.join('\n'), 1);
  assert.equal((text.match(/^@@/gm) ?? []).length, 2, '两处改动应各自成 hunk');
  assert.match(text, /-L2\n\+CHANGED2/);
  assert.match(text, /-L9\n\+CHANGED9/);
});

test('unifiedDiff：无改动返回空串', () => {
  assert.equal(unifiedDiff('a\nb', 'a\nb'), '');
});

test('diffFromTexts：历史回放的 diff 带 hunk 头，且按 LCS 对齐', () => {
  const diff = diffFromTexts('a\nb\nc', 'a\nx\nb\nc');
  assert.match(diff, /^@@ /, '给 Kotlin 的 unified diff 必须有 hunk 头');
  assert.match(diff, /\+x/);
  assert.ok(!/^-b/.test(diff), 'b 未改动，不得出现在删除行');
});

test('diffFromArgs：write 整文件新增也带 hunk 头', () => {
  const diff = diffFromArgs(JSON.stringify({ file_path: 'a.js', content: 'line1\nline2' }));
  assert.equal(diff, '@@ -0,0 +1,2 @@\n+line1\n+line2');
});
