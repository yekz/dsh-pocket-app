// 内联面板像底栏浮窗那样，内层卡片四周有留白包围，不贴外壳边缘。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

test('面板内容加左右下各 8dp 包围', () => {
  const src = readNative('NativeInlinePanel.kt');
  const body = src.slice(src.indexOf('container.scroller.addView(panel'), src.indexOf('root.addView(container.scrim'));
  assert.match(body, /leftMargin = Theme\.dp\(activity, 8f\)/, '左边留白');
  assert.match(body, /rightMargin = Theme\.dp\(activity, 8f\)/, '右边留白');
  assert.match(body, /bottomMargin = Theme\.dp\(activity, DOCK_BOTTOM_PAD_DP\)/, '下方留白');
});

test('内容测量宽度扣掉包围，高度算进下方留白', () => {
  const src = readNative('NativeInlinePanel.kt');
  const body = src.slice(src.indexOf('private fun layoutSheet()'), src.indexOf('private fun buildCard('));
  assert.match(body, /sheetWidth - Theme\.dp\(activity, 16f\)/, '子视图测量宽度扣左右包围');
  assert.doesNotMatch(body, /list\.measure\(/, '列表不重复测量');
  assert.match(body, /Theme\.dp\(activity, 8f\)/, '总高含下方留白');
});
