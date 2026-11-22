// 工具行紧凑守卫：行高用 ROW_MIN_H_DP，明细 GONE 时不留间距。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = new URL('../../', import.meta.url);
const view = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');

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

test('工具行最小高度用 ROW_MIN_H_DP，不再硬编码 24f', () => {
  const body = bodyOf('private fun addRow(');
  assert.match(body, /minimumHeight = Theme\.dp\(activity, ROW_MIN_H_DP\)/, '行高具名常量');
  assert.match(view, /ROW_MIN_H_DP = 20f/, '行高压到 20dp，去掉工具后的巨大空白');
});

test('明细 View 初始 GONE 且无额外 margin', () => {
  const body = bodyOf('private fun addRow(');
  assert.match(body, /visibility = View\.GONE/, '明细默认收起');
  const add = body.slice(body.indexOf('host.addView(detail'));
  assert.doesNotMatch(add.slice(0, 200), /topMargin|bottomMargin/, '明细不加上下 margin');
});
