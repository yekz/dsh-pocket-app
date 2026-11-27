// 两种浮起起点共用一套外壳：底栏浮窗从底栏背后抽出，输入区面板从输入框上方浮起。
// 样式统一由 SheetContainer 提供，调用方只给定位与起点。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const container = readNative('SheetContainer.kt');
const live = readNative('LivePanelView.kt');
const inline = readNative('NativeInlinePanel.kt');

test('公共外壳提供两种浮起起点', () => {
  assert.match(container, /enum class Origin/, '外壳要声明起点枚举');
  assert.match(container, /FOOT/, '底栏起点');
  assert.match(container, /ABOVE_INPUT/, '输入区起点');
  assert.match(container, /fun playOpen\(/, '外壳统一播放浮入动画');
  assert.match(container, /fun entryOffset\(/, '外壳统一算浮入起点位移');
  const offset = container.slice(container.indexOf('fun entryOffset('));
  assert.match(offset, /sheetHeight \+ Theme\.dp\(activity, 16f\)/, '底栏起点藏在底栏背后');
  assert.match(offset, /Theme\.dp\(activity, 16f\)\.toFloat\(\)/, '输入区起点只挪 16dp');
});

test('底栏浮窗接入公共外壳，不再自带外壳 View', () => {
  assert.match(live, /SheetContainer\(activity\)/, '底栏浮窗必须用公共外壳');
  assert.match(live, /Origin\.FOOT/, '底栏浮窗从底栏浮起');
  assert.match(live, /container\.playOpen\(/, '浮入动画走公共外壳');
  assert.doesNotMatch(live, /private val scrim = View\(activity\)/, '遮罩不再自带');
  assert.doesNotMatch(live, /private val sheet = LinearLayout\(activity\)/, '外壳不再自带');
  assert.doesNotMatch(live, /private val grabLine = View\(activity\)/, '抓手不再自带');
});

test('三个输入面板接入同一外壳，起点改为输入框上方', () => {
  assert.match(inline, /SheetContainer\(activity\)/, '输入面板用公共外壳');
  assert.match(inline, /Origin\.ABOVE_INPUT/, '输入面板从输入框上方浮起');
  assert.match(inline, /container\.playOpen\(/, '浮入动画走公共外壳');
  assert.doesNotMatch(inline, /grab\.visibility = View\.GONE/, '公共外壳保留抓手');
});

test('外壳样式取底栏那套：surface2 外壳配 lineStrong 细描边', () => {
  assert.match(
    container,
    /sheet\.background = Theme\.rounded\(p\.surface2, Theme\.dp\(activity, 14f\)\.toFloat\(\), p\.lineStrong, 1f\)/,
    '外壳底色与描边照底栏浮窗',
  );
  assert.doesNotMatch(container, /sheet\.background = Theme\.rounded\(p\.paper/, '不再用 paper 外壳');
});
