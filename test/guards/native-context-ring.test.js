// 统计栏的上下文占比：数字后面跟一个圆环，代替「%」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

test('圆环放在 token 用量后面，「文 N」数字与百分号都去掉', () => {
  const chat = readNative('NativeChatView.kt');
  assert.match(chat, /ContextRingSpan/, '用圆环 span 画占比');
  assert.doesNotMatch(chat, /append\("文 "\)/, '文 前缀已删');
  assert.doesNotMatch(chat, /base\.append\(ctx\.toString\(\)\)/, '数字已删');
  assert.match(chat, /joinToString\(" · "\)[\s\S]{0,200}?ContextRingSpan/, '圆环在统计段之后');
});

test('圆环 span 按占比画弧', () => {
  const src = nativeSource();
  assert.match(src, /class ContextRingSpan/, '圆环 span 存在');
  assert.match(src, /drawArc|arcTo/, '画弧而非整圆');
  assert.match(src, /sweepAngle|sweep/, '弧长随占比变化');
});
