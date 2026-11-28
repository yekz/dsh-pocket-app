// 返回行为统一：返回键与右滑共用一条按 View Z 序收起的链。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readNative } from '../helpers/native-source.js';

const patch = readFileSync(new URL('../../tools/patch-android-gradle.mjs', import.meta.url), 'utf8');
const shell = readNative('NativeShell.kt');
const panels = readNative('PanelController.kt');
const log = readNative('LogView.kt');

function bodyOf(src, start, length = 2400) {
  const at = src.indexOf(start);
  assert.ok(at >= 0, `源码里要有 ${start}`);
  return src.slice(at, at + length);
}

test('返回链按 Z 序收：二级面板先于聊天页，抽屉与浮窗先于聊天页', () => {
  const chain = bodyOf(shell, 'fun handleBack()', 1700);
  const order = [
    chain.indexOf('codeViewer != null'),
    chain.indexOf('openProgress'),
    chain.indexOf('panels.handleBack()'),
    chain.indexOf('rightOpen'),
    chain.indexOf('drawerOpen'),
    chain.indexOf('isLivePanelOpen()'),
    chain.indexOf('chatView?.open'),
  ];
  assert.ok(order.every((at) => at >= 0), `返回链缺层：${JSON.stringify(order)}`);
  for (let i = 1; i < order.length; i += 1) {
    assert.ok(order[i - 1] < order[i], `第 ${i} 层比上一层先被关掉：${JSON.stringify(order)}`);
  }
});

test('壳只认一份「右滑返回页」判据，四个二级页与代码查看器都在其中', () => {
  const src = bodyOf(shell, 'fun swipeBackPageOpen()', 400);
  assert.match(src, /panels\.hasOpenPage\(\)/, '二级页判据归 PanelController');
  assert.match(src, /codeViewer != null/, '代码查看器也算右滑返回页');
  const panelBody = bodyOf(panels, 'fun hasOpenPage()', 200);
  for (const flag of ['notifyOpen', 'crashOpen', 'logOpen', 'settingsOpen']) {
    assert.match(panelBody, new RegExp(flag), `${flag} 必须进右滑返回页判据`);
  }
});

test('Activity 在抽屉手势之前认右滑返回，阈值只有一份', () => {
  const dispatch = bodyOf(patch, 'override fun dispatchTouchEvent', 2600);
  assert.match(dispatch, /swipeBackPageOpen\(\)/, 'Activity 要问壳当前是不是返回页');
  assert.match(dispatch, /s\.handleBack\(\)/, '右滑返回走系统返回键同一条链');
  const pageAt = dispatch.indexOf('swipeBackPageOpen()');
  const panelAt = dispatch.indexOf('panelSideFor(');
  assert.ok(pageAt >= 0 && panelAt >= 0 && pageAt < panelAt, '右滑返回要先于抽屉手势裁决');
  assert.match(patch, /SWIPE_BACK_EDGE_DP/, '起手边缘阈值要有常量');
  assert.match(patch, /SWIPE_BACK_DP/, '松手位移阈值要有常量');
});

test('日志页不再自带一套右滑手势', () => {
  assert.ok(!log.includes('addSwipeBack'), '日志页手势已收到 Activity，不再各写一份');
});

test('手势拉开左抽屉也走 openDrawer，底栏浮窗必收', () => {
  const settle = bodyOf(shell, 'fun settle(open: Boolean)', 500);
  assert.match(settle, /openDrawer\(\)/, 'settle(true) 必须复用 openDrawer 的收浮窗路径');
  const open = bodyOf(shell, 'override fun openDrawer()', 400);
  assert.match(open, /closeLivePanel\(\)/, 'openDrawer 必须先收底栏浮窗');
});
