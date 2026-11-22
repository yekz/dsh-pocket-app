// 子工具渲染守卫：子工具与普通工具唯一区别是缩进，渲染能力必须一致（输入/输出/diff/错误）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = new URL('../../', import.meta.url);
const view = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');

const start = view.indexOf('private fun buildActivityRows(');
const fn = view.slice(start, view.indexOf('  // ---- 帧分派 ----', start));

test('子工具复用统一工具行构建，不自己写一份残缺渲染', () => {
  assert.match(fn, /private fun addToolRow\(/, '要有统一的工具行构建函数');
  const sub = fn.slice(fn.indexOf('"sub" ->'), fn.indexOf('"context" ->'));
  assert.match(sub, /addToolRow\(/, 'sub 分支必须复用 addToolRow');
  assert.doesNotMatch(sub, /addIoBlock/, 'sub 分支不得自己拼输入/输出块');
  const tool = fn.slice(fn.indexOf('else ->'));
  assert.match(tool, /addToolRow\(/, '普通工具也走 addToolRow');
});

test('统一工具行构建覆盖输入/输出/diff/错误', () => {
  const m = fn.match(/private fun applyToolResult\([\s\S]*?\n  \}/);
  assert.ok(m, 'applyToolResult 函数存在');
  for (const call of ['renderToolInput(', 'renderToolOutput(', 'renderDiff(', 'setDiff(']) {
    assert.ok(m[0].includes(call), 'applyToolResult 必须调用 ' + call);
  }
});
