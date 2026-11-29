// 顶栏与输入区的视觉收敛：去掉装饰线、平台图标、延时绿点与两个 chip 的底。
// 这些守卫只管「不画」，不钉尺寸与位置——布局数字由原有守卫负责。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const top = () => readNative('TopBarView.kt');
const chat = () => readNative('NativeChatView.kt');

test('顶栏不再画底部分隔线', () => {
  assert.doesNotMatch(top(), /addView\(divider/, '顶栏底部那条 1dp 线要去掉');
});

test('消息区两端渐变方向正确：实色贴边、透明朝内', () => {
  const src = chat();
  assert.match(src, /colors = intArrayOf\(paper, clear\)/, '两端都用实色在前、透明在后');
  assert.match(src, /Orientation\.TOP_BOTTOM[\s\S]{0,120}Orientation\.BOTTOM_TOP/,
    '顶部朝下渐隐、底部朝上渐隐');
});

test('顶栏背景是纸色向下渐隐', () => {
  const src = top();
  assert.match(src, /topBarBackground/, '顶栏用渐变背景');
  assert.match(src, /GradientDrawable\.Orientation\.TOP_BOTTOM/, '从上到下渐隐');
  assert.match(src, /p\.paper and 0x00FFFFFF/, '透明端同 RGB，不起灰带');
});

test('顶栏不再画平台图标，抽屉仍保留平台字形', () => {
  assert.doesNotMatch(top(), /Glyphs\.Platform/, '顶栏平台图标要去掉');
  assert.match(readNative('DrawerView.kt'), /Glyphs\.Platform/, '抽屉的机器图标不受影响');
});

test('延时读数不再带绿点', () => {
  assert.doesNotMatch(top(), /addView\(dot/, 'LaneRow 里的圆点不画');
});

test('标题在整条顶栏里绝对居中', () => {
  const src = top();
  assert.match(src, /addView\(titleBox, FrameLayout\.LayoutParams/, '标题组走外层 FrameLayout 居中');
  assert.match(src, /Gravity\.CENTER/, '标题用 Gravity.CENTER 定位');
});

test('权限键与模型 chip 去掉底色和描边，布局参数不动', () => {
  const src = chat();
  assert.match(src, /permBtn\.background = null/, '权限键的底要清掉');
  assert.doesNotMatch(
    src.slice(src.indexOf('modelChip = LinearLayout'), src.indexOf('bar.addView(modelChip)')),
    /background = Theme\.rounded/,
    '模型 chip 不再画胶囊底',
  );
  assert.match(src, /Theme\.dp\(activity, SMALL_BTN_DP\), Theme\.dp\(activity, SMALL_BTN_DP\)/,
    '权限键 38dp 见方不变');
  assert.match(src, /minimumHeight = Theme\.dp\(activity, 32f\)/, '模型 chip 32dp 高度不变');
});

test('输入框圆角 21dp，收起态左右成半圆弧', () => {
  const src = chat();
  assert.match(src, /COMPOSER_RADIUS_DP = 21f/, '半径要有具名常量');
  assert.match(src, /Theme\.card\(activity, palette\.panel, Theme\.dp\(activity, COMPOSER_RADIUS_DP\)\.toFloat\(\), palette\.line\)/,
    '输入框用半圆半径：panel 底 + line 描边');
});
