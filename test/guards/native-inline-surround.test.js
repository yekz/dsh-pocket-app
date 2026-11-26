// 内联面板的大窗包小窗：两层都圆角、四边等距，留白颜色由外壳统一。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

test('小窗四周各留同一个 8dp 边距，不贴大窗边缘', () => {
  const src = readNative('NativeInlinePanel.kt');
  const body = src.slice(src.indexOf('container.scroller.removeAllViews()'), src.indexOf('root.addView(container.scrim'));
  for (const side of ['left', 'right', 'top']) {
    assert.match(body, new RegExp(`${side}Margin = Theme\\.dp\\(activity, DOCK_PAD_DP\\)`), `${side} 留白用同一常量`);
  }
  // ScrollView 吞 child 的 bottomMargin，底边留白只能给 scroller 自己。
  assert.match(
    body,
    /scroller\.setPadding\(\s*0\s*,\s*0\s*,\s*0\s*,\s*Theme\.dp\(activity, DOCK_PAD_DP\)\s*\)/,
    'scroller 要有 8dp paddingBottom，滚到底才不贴外壳',
  );
  assert.doesNotMatch(body, /bottomMargin = Theme\.dp/, 'child 的 bottomMargin 会被 ScrollView 吞掉，不能当留白');
  assert.doesNotMatch(src, /DOCK_BOTTOM_PAD_DP/, '不再有只管一边的留白常量');
});

test('内容测量宽度扣掉四周包围，高度算进上下留白', () => {
  const src = readNative('NativeInlinePanel.kt');
  const body = src.slice(src.indexOf('private fun layoutSheet()'), src.indexOf('private fun buildCard('));
  assert.match(body, /sheetWidth - Theme\.dp\(activity, DOCK_PAD_DP \* 2f\)/, '子视图测量宽度扣左右包围');
  assert.doesNotMatch(body, /list\.measure\(/, '列表不重复测量');
  assert.match(body, /viewportHeight \+ grab \+ Theme\.dp\(activity, DOCK_PAD_DP\)/, '总高含上方留白');
});
