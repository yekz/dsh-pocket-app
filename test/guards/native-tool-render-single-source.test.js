// 工具行渲染单源守卫：历史与实时共用 applyToolResult，hasDiff/hasRead 判定只有一处。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = new URL('../../', import.meta.url);
const view = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');

test('工具结果渲染有单一函数 applyToolResult', () => {
  assert.match(view, /private fun applyToolResult\(/, '必须有统一渲染函数');
  // 两条路径都调用它
  const calls = view.match(/applyToolResult\(/g) || [];
  assert.ok(calls.length >= 3, '定义 + 历史 + 实时都调用 applyToolResult');
});

test('hasDiff/hasRead 判定只在 applyToolResult 一处', () => {
  const total = (view.match(/val hasDiff\s*=/g) || []).length;
  assert.equal(total, 1, 'hasDiff 判定只能有一处，当前 ' + total);
  const reads = (view.match(/val hasRead\s*=/g) || []).length;
  assert.equal(reads, 1, 'hasRead 判定只能有一处，当前 ' + reads);
});

test(' diff 与专用卡渲染只在 applyToolResult 一处', () => {
  const fn = view.slice(view.indexOf('private fun applyToolResult('));
  const body = fn.slice(0, fn.indexOf('\n  }'));
  assert.match(body, /ReadRender\.render\(/, 'read 卡在统一函数');
  assert.match(body, /renderDiff\(diff\)/, 'diff 卡在统一函数');
});
