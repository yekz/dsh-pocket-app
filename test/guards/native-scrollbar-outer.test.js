// 内联面板的滚动容器挂在外层 sheet 上；滚动条永久隐藏，越界回弹仍提示还有内容。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

test('共用外壳提供滚动容器', () => {
  const src = readNative('SheetContainer.kt');
  assert.match(src, /val scroller: ScrollView/, '外壳持有 ScrollView');
  assert.match(src, /sheet\.addView\(scroller/, 'scroller 直接挂 sheet');
});

test('共用外壳永久隐藏滚动条，内容溢出仍可滚', () => {
  const src = readNative('SheetContainer.kt');
  assert.match(src, /isVerticalScrollBarEnabled\s*=\s*false/, '竖滚动条永远不显示');
  assert.match(src, /isHorizontalScrollBarEnabled\s*=\s*false/, '横滚动条永远不显示');
  assert.match(src, /OVER_SCROLL_IF_CONTENT_SCROLLS/, '越界回弹保留，用户仍知道下面有内容');
});

test('内容卡片挂到外壳的 scroller，不在内容卡片内建 ScrollView', () => {
  const src = readNative('NativeInlinePanel.kt');
  const body = src.slice(src.indexOf('container.scroller.removeAllViews()'), src.indexOf('root.addView(container.scrim'));
  assert.match(body, /container\.scroller\.addView\(panel/, '内容卡片挂外壳滚动容器');
  assert.doesNotMatch(src.slice(src.indexOf('private fun buildCard('), src.indexOf('private fun buildQuickSearches')),
    /ScrollView\(activity\)/, '内容卡片里不再建 ScrollView');
});
