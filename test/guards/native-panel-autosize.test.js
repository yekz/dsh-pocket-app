// 面板高度按内容自适应：列表在卡片里是普通子 View，不再单独重复测量。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

test('列表不再单独重复测量，高度自适应不空一大截', () => {
  const src = readNative('NativeInlinePanel.kt');
  const body = src.slice(src.indexOf('var contentH = panel.paddingTop'), src.indexOf('val panelHeight ='));
  assert.doesNotMatch(body, /list\.measure\(/, '列表不单独测量，避免重复计数');
  assert.doesNotMatch(body, /contentH \+= list\.measuredHeight/, '不重复加列表高度');
});

test('内容卡片底部留白计入总高', () => {
  const src = readNative('NativeInlinePanel.kt');
  const body = src.slice(src.indexOf('val panelHeight ='), src.indexOf('val topMargin ='));
  assert.match(body, /Theme\.dp\(activity, 8f\)/, '下方 8dp 包围计入高度');
});
