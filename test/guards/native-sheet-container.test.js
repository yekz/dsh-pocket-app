// 共用浮层容器：底栏浮窗与三个输入区面板（加号/权限/模型）统一结构与配色。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

test('有共用浮层容器组件，且不自行挂载子 View', () => {
  const src = nativeSource();
  assert.match(src, /class SheetContainer/, '共用容器存在');
  assert.match(src, /val scrim: View/, '外层遮罩');
  assert.match(src, /val sheet: LinearLayout/, '内层面板');
  const container = readNative('SheetContainer.kt');
  // 容器只造 View，不 addView 自己：调用方各自挂到宿主，否则二次挂载闪退。
  assert.doesNotMatch(container, /addView\(scrim/, '遮罩不挂到容器自身');
});

test('大窗包小窗：外壳与卡片同色，四边留白同色', () => {
  const src = readNative('SheetContainer.kt');
  assert.match(src, /p\.scrim/, '遮罩用 scrim');
  assert.match(
    src,
    /sheet\.background = Theme\.rounded\(p\.paper, Theme\.dp\(activity, 14f\)\.toFloat\(\), p\.line, 1f\)/,
    '外壳与内层卡片同用 paper，靠细描边勾边',
  );
  assert.doesNotMatch(src, /sheet\.background = Theme\.rounded\(p\.surface2/, '外壳不再画灰色边带');
});

test('三个输入面板接入共用容器，底栏浮窗保持自己的 surface2', () => {
  // 断言读具体文件：全量拼接里「谁挨着谁」由文件排序决定，换个文件位置就会误报。
  const panel = readNative('NativeInlinePanel.kt');
  assert.match(panel, /private val container = SheetContainer\(activity\)/, '内联面板接入');
  const live = readNative('LivePanelView.kt');
  assert.match(live, /p\.surface2/, '底栏浮窗面板底色 surface2');
  assert.match(live, /p\.scrim/, '底栏浮窗遮罩 scrim');
});
