// 浅色主题不用渐变：纯白渐变叠在白底上会糊住文字，深色才保留淡出效果。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource } from '../helpers/native-source.js';

test('顶栏渐变只在深色主题启用', () => {
  const src = nativeSource();
  const body = src.slice(src.indexOf('private fun topBarBackground('), src.indexOf('private fun dp(', src.indexOf('private fun topBarBackground(')));
  assert.match(body, /isDark/, '按主题判断');
  assert.match(body, /Theme\.rounded\(p\.surface\)/, '浅色用实色');
});

test('消息区边缘渐变只在深色主题挂', () => {
  const src = nativeSource();
  assert.match(src, /fadeView\(activity, palette\.paper, top = true\)/, '深色仍挂顶部遮罩');
  assert.match(src, /isDark\(activity\)/, '有主题判断');
});
