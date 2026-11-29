// 浅色模式也要有消息区上下渐变；输入框只画一层 panel 底色，外圈不再套描边。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

test('消息区上下渐变两种主题都挂，不再按主题跳过', () => {
  const src = nativeSource();
  const body = src.slice(src.indexOf('val scrollHost = FrameLayout'), src.indexOf('root.addView(scrollHost'));
  assert.doesNotMatch(body, /if \(Theme\.isDark/, '不再只在深色挂遮罩');
  assert.equal((body.match(/fadeView\(activity, palette\.paper/g) ?? []).length, 2, '上下两道遮罩都在');
});

test('输入框只画 panel 底色，外圈不再套描边', () => {
  const src = nativeSource();
  const anchor = src.indexOf('composerRoot = composer');
  const start = src.indexOf('val box = LinearLayout(activity).apply {', anchor);
  const end = src.indexOf('composerBox = box', start);
  const block = src.slice(start, end);
  assert.match(
    block,
    /Theme\.rounded\(palette\.panel, Theme\.dp\(activity, COMPOSER_RADIUS_DP\)\.toFloat\(\)\)/,
    '输入框只画 panel 底，不套描边',
  );
  assert.doesNotMatch(block, /palette\.(composerBox|composerStroke)/, '不用已删除的输入框专用色');
  assert.doesNotMatch(block, /elevation\s*=\s*Theme\.dp\(/, '不画 elevation 灰影');
});
