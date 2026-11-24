// 展开工具调用/本轮总结后自动上滚：等布局完成再定位，展开内容不被输入框挡住。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource } from '../helpers/native-source.js';

const src = () => nativeSource();

test('展开行后等布局完成再滚动', () => {
  const s = src();
  assert.match(s, /revealRow\(rowView\)/, '工具行点开调 revealRow');
  assert.match(s, /private fun revealRow/, 'revealRow 存在');
  const body = s.slice(s.indexOf('private fun revealRow'));
  assert.match(body, /post \{[\s\S]{0,200}?getLocationOnScreen/, '下一帧测量后再定位');
});

test('回到底部按钮在页面居中', () => {
  const s = src();
  assert.match(s, /addView\(toBottomBtn, FrameLayout\.LayoutParams\([\s\S]{0,120}?Gravity\.CENTER/,
    '按钮用 Gravity.CENTER 定位');
});
