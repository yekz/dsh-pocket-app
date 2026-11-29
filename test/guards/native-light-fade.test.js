// 浅色模式也要有消息区上下渐变；输入框的底色与描边由 Theme.card 一次给出，不再单画一层底。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

test('消息区上下渐变两种主题都挂，不再按主题跳过', () => {
  const src = nativeSource();
  const body = src.slice(src.indexOf('val scrollHost = FrameLayout'), src.indexOf('root.addView(scrollHost'));
  assert.doesNotMatch(body, /if \(Theme\.isDark/, '不再只在深色挂遮罩');
  assert.equal((body.match(/fadeView\(activity, palette\.paper/g) ?? []).length, 2, '上下两道遮罩都在');
});

test('输入框底与线由 Theme.card 统一给出，不再单画一层底色', () => {
  const src = nativeSource();
  const anchor = src.indexOf('composerRoot = composer');
  const start = src.indexOf('val box = LinearLayout(activity).apply {', anchor);
  const end = src.indexOf('composerBox = box', start);
  const block = src.slice(start, end);
  assert.match(
    block,
    /Theme\.card\(activity, palette\.panel, Theme\.dp\(activity, COMPOSER_RADIUS_DP\)\.toFloat\(\), palette\.line\)/,
    '输入框用 card：panel 底 + line 描边 + 顶部内高光',
  );
  assert.doesNotMatch(block, /Theme\.rounded\(/, '不在 card 之外再叠一层底');
  assert.doesNotMatch(block, /palette\.(composerBox|composerStroke)/, '不用已删除的输入框专用色');
  assert.doesNotMatch(block, /elevation\s*=\s*Theme\.dp\(/, '不画 elevation 灰影');
});
