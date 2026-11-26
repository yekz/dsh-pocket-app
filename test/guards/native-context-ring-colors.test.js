// 统计行：去掉延时与「文 N」数字；圆环按 1/3、2/3 分档着色，缩小并垂直居中，
// 与前面的用量留出可见间距；整行数字用等宽字面。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const chat = () => readNative('NativeChatView.kt');

test('统计行不再显示网络延时', () => {
  const src = chat();
  assert.match(src, /val line = ""/, '线路读数置空');
  assert.doesNotMatch(src, /parts\.add\(line\)/, '不再往统计行拼延时');
});

test('统计行不再显示「文 N」数字，只留圆环', () => {
  const src = chat();
  assert.doesNotMatch(src, /append\("文 "\)/, '文 前缀删除');
  assert.doesNotMatch(src, /base\.append\(ctx\.toString\(\)\)/, '数字删除');
});

test('圆环按 1/3、2/3 阈值分绿/陶土/红', () => {
  const src = chat();
  assert.match(src, /contextRingColor\(/, '有专门的分档函数');
  const ctx = src.slice(src.indexOf('private fun contextRingColor('));
  assert.match(ctx, /33/, '1/3 阈值');
  assert.match(ctx, /66/, '2/3 阈值');
  assert.match(ctx, /p\.lan/, '低占比绿');
  assert.match(ctx, /p\.clay/, '中占比陶土');
  assert.match(ctx, /p\.off/, '高占比红');
});

test('圆环缩小、左边留距、垂直居中', () => {
  const src = chat();
  assert.match(src, /Theme\.dp\(activity, 10f\)/, '圆环尺寸 10dp');
  const block = src.slice(src.indexOf('if (ctx >= 0L) {'), src.indexOf('metaBase = base'));
  const gapAt = block.search(/base\.append\(" +"\)/);
  const markAt = block.indexOf('val ringStart = base.length');
  assert.ok(gapAt >= 0, '圆环前要追加空格');
  assert.ok(gapAt < markAt, '空格得写在 span 之前；span 覆盖的字符被圆环绘制替代，写在里面看不见');
  assert.match(block, /ringStart, base\.length/, 'span 只覆盖占位字符');
});

test('统计行数字用等宽字面', () => {
  const src = chat();
  assert.match(src,
    /composerMeta = Theme\.text\(activity, 10\.5f, palette\.muted, Theme\.Face\.MONO\)/,
    '统计行用 MONO 字面，数字等宽');
});

test('圆环 span 按 fontMetrics 垂直居中', () => {
  const ring = readNative('ContextRingSpan.kt');
  assert.match(ring, /fm\.ascent = minOf|fm\.descent = maxOf/, '按字体度量调整 span 上下边界实现居中');
});
