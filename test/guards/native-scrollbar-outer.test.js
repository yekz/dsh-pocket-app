// 内联面板的滚动容器挂在外层 sheet 上，滚动条贴外框右缘，不贴内层内容卡片。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

test('共用外壳提供滚动容器', () => {
  const src = readNative('SheetContainer.kt');
  assert.match(src, /val scroller: ScrollView/, '外壳持有 ScrollView');
  assert.match(src, /sheet\.addView\(scroller/, 'scroller 直接挂 sheet');
});

test('内容卡片挂到外壳的 scroller，不在内容卡片内建 ScrollView', () => {
  const src = readNative('NativeInlinePanel.kt');
  const body = src.slice(src.indexOf('container.scroller.removeAllViews()'), src.indexOf('root.addView(container.scrim'));
  assert.match(body, /container\.scroller\.addView\(panel/, '内容卡片挂外壳滚动容器');
  assert.doesNotMatch(src.slice(src.indexOf('private fun buildCard('), src.indexOf('private fun buildQuickSearches')),
    /ScrollView\(activity\)/, '内容卡片里不再建 ScrollView');
});
