// 输入面板收起动效：与底栏浮窗共用 playClose，状态先翻、View 延迟清理。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const src = readNative('NativeInlinePanel.kt');

function bodyOf(name) {
  const at = src.indexOf(name);
  assert.notEqual(at, -1, `找不到 ${name}`);
  const open = src.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  assert.fail(`${name} 没有闭合`);
}

test('dismiss 先翻状态并走共享收起动画，不直接拆 View', () => {
  const body = bodyOf('fun dismiss()');
  assert.match(body, /container\.playClose/, '收起动画走公共外壳');
  assert.match(body, /opened = false/, '点关闭后立刻不再算打开');
  assert.match(body, /isClickable = false/, '动画期间遮罩不能再吞点击');
  assert.doesNotMatch(body, /removeView/, 'View 要等动画结束再拆');
});

test('finishDismiss 统一清理视图树与滚动偏移', () => {
  const body = bodyOf('private fun finishDismiss()');
  assert.match(body, /removeView/, '动画结束后移除外壳与遮罩');
  assert.match(body, /scroller\.scrollTo\(\s*0\s*,\s*0\s*\)/, '滚动偏移归零');
  assert.match(body, /opened = false/, '清理后状态仍是关闭');
});

test('换面板走即时清理，不等旧动画落位', () => {
  const show = src.slice(src.indexOf('fun show(anchor: View'), src.indexOf('private fun layoutSheet()'));
  assert.match(show, /dismissNow\(\)/, 'show 必须立即清旧面板');
  const now = bodyOf('private fun dismissNow()');
  assert.match(now, /container\.cancelAnimations\(\)/, '取消在飞动画');
  assert.match(now, /finishDismiss\(\)/, '立即回收 View');
});
