// 内联面板的大窗包小窗：两层都圆角、四边等距，留白颜色由外壳统一。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

test('大框四边各留 8dp，小窗不自带边距，顶部没有把手', () => {
  const src = readNative('NativeInlinePanel.kt');
  const body = src.slice(src.indexOf('container.paint()'), src.indexOf('root.addView(container.scrim'));
  assert.match(
    body,
    /sheet\.setPadding\(\s*Theme\.dp\(activity, DOCK_PAD_DP\)\s*,\s*Theme\.dp\(activity, DOCK_PAD_DP\)\s*,\s*Theme\.dp\(activity, DOCK_PAD_DP\)\s*,\s*Theme\.dp\(activity, DOCK_PAD_DP\)\s*,?\s*\)/,
    '外壳四边都用 DOCK_PAD_DP，形成完整一圈留白',
  );
  assert.match(body, /grab\.visibility = View\.GONE/, '面板不画顶部把手');
  assert.doesNotMatch(body, /Margin = Theme\.dp/, '小窗不再自带边距，留白全归外壳');
  assert.doesNotMatch(body, /scroller\.setPadding\(/, '滚动容器不再单独垫底');
  assert.doesNotMatch(src, /DOCK_BOTTOM_PAD_DP/, '不再有只管一边的留白常量');
});

test('内容测量宽度扣掉四周包围，高度算进上下留白', () => {
  const src = readNative('NativeInlinePanel.kt');
  const body = src.slice(src.indexOf('private fun layoutSheet()'), src.indexOf('private fun buildCard('));
  assert.match(body, /sheetWidth - Theme\.dp\(activity, DOCK_PAD_DP \* 2f\)/, '子视图测量宽度扣左右包围');
  assert.doesNotMatch(body, /list\.measure\(/, '列表不重复测量');
  assert.match(body, /viewportHeight \+ footerH \+ Theme\.dp\(activity, DOCK_PAD_DP\) \* 2/, '总高含底部固定动作区和外壳上下 8dp 留白');
});
