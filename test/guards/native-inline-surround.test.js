// 内联面板的大窗包小窗：与底栏浮窗共用外壳，保留抓手，留白由外壳统一给。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

test('共用外壳保留抓手，左右与底部各留 8dp', () => {
  const src = readNative('NativeInlinePanel.kt');
  const body = src.slice(src.indexOf('container.paint()'), src.indexOf('root.addView(container.scrim'));
  assert.match(
    body,
    /sheet\.setPadding\(\s*Theme\.dp\(activity, DOCK_PAD_DP\)\s*,\s*0f?\s*,\s*Theme\.dp\(activity, DOCK_PAD_DP\)\s*,\s*Theme\.dp\(activity, DOCK_PAD_DP\)\s*,?\s*\)/,
    '外壳左右与底部留白，顶部由抓手占位',
  );
  assert.doesNotMatch(body, /grab\.visibility = View\.GONE/, '公共外壳的抓手要保留');
  assert.doesNotMatch(body, /Margin = Theme\.dp/, '小窗不再自带边距，留白全归外壳');
  assert.doesNotMatch(body, /scroller\.setPadding\(/, '滚动容器不再单独垫底');
  assert.doesNotMatch(src, /DOCK_BOTTOM_PAD_DP/, '不再有只管一边的留白常量');
});

test('内容测量宽度扣掉左右包围，高度算进抓手和底部留白', () => {
  const src = readNative('NativeInlinePanel.kt');
  const body = src.slice(src.indexOf('private fun layoutSheet()'), src.indexOf('private fun buildCard('));
  assert.match(body, /sheetWidth - Theme\.dp\(activity, DOCK_PAD_DP \* 2f\)/, '子视图测量宽度扣左右包围');
  assert.doesNotMatch(body, /list\.measure\(/, '列表不重复测量');
  assert.match(body, /container\.grabHeight\(\)/, '总高要算上共享外壳的抓手');
  assert.match(body, /Theme\.dp\(activity, DOCK_PAD_DP\)/, '总高含底部固定留白');
});
