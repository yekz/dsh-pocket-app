// 浅色模式也要有消息区上下渐变；输入框不用硬描边，靠底色与柔和阴影表达边界。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

test('消息区上下渐变两种主题都挂，不再按主题跳过', () => {
  const src = nativeSource();
  const body = src.slice(src.indexOf('val scrollHost = FrameLayout'), src.indexOf('root.addView(scrollHost'));
  assert.doesNotMatch(body, /if \(Theme\.isDark/, '不再只在深色挂遮罩');
  assert.equal((body.match(/fadeView\(activity, palette\.paper/g) ?? []).length, 2, '上下两道遮罩都在');
});

test('输入框不画硬描边，靠底色与柔和阴影', () => {
  const src = nativeSource();
  const anchor = src.indexOf('composerRoot = composer');
  const start = src.indexOf('val box = LinearLayout(activity).apply {', anchor);
  const end = src.indexOf('composerBox = box', start);
  const block = src.slice(start, end);
  assert.match(block, /palette\.composerBox/, '用专用底色');
  assert.doesNotMatch(block, /palette\.composerStroke/, '不画描边');
  assert.doesNotMatch(block, /elevation\s*=\s*Theme\.dp\(/, '不画 elevation 灰影，靠底色差');
});
