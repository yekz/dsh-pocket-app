'use strict';
// 原生抽屉产物预览/下载守卫：确认 Kotlin 侧接线不被静默拆掉。
// 与 native-shell.test.js 同款源码断言（Kotlin 不在 node:test 的编译范围）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { nativeSource } from '../helpers/native-source.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const D = 'app/src-tauri/android/native/';
const right = read(D + 'RightDrawerView.kt');
const shell = nativeSource();
const actions = read(D + 'ShellActions.kt');
const all = [right, shell, actions].join('\n');

test('产物抽屉按扩展名分流：可预览走预览，其余走下载', () => {
  assert.match(right, /isPreviewable/, '抽屉必须按扩展名判定是否可预览');
  assert.match(right, /showArtifactPreview/, '可预览文件走 App 内预览');
  assert.match(right, /downloadArtifact/, '其他文件走 App 内下载');
  assert.ok(!/openExternal\(url\)/.test(right.slice(right.indexOf('artifactRow'))),
    '产物行不再直接 openExternal（那会打开网页而非下载）');
});

test('预览 URL 用预览端点常量，与下载端点分开', () => {
  assert.match(right, /ARTIFACT_PREVIEW_PATH/, '必须引用预览端点常量');
  assert.equal(/ARTIFACT_PREVIEW_PATH = "\/__dsh-pocket\/preview"/.test(right), true);
});

test('预览覆盖层避开状态栏，并支持右滑返回', () => {
  assert.match(all, /safe|StatusBar|statusBar|systemBars|insets|fitsSystemWindows/i,
    '预览覆盖层必须处理系统栏避让');
  assert.match(all, /swipe|Swipe|RIGHT|rightSwipe|onTouch|ACTION_MOVE/i,
    '预览覆盖层必须支持右滑返回');
});

test('预览 WebView 对齐主壳配置：不 overview 缩放，按明暗设状态栏配色', () => {
  const open = shell.slice(shell.indexOf('override fun showArtifactPreview'), shell.indexOf('private fun closeArtifactPreview'));
  assert.match(open, /loadWithOverviewMode *= *false/,
    '预览 WebView 不能开 overview 缩放，否则标题被顶下去（对齐 MainActivity.kt:427）');
  assert.match(open, /statusBarColor/, '进入预览要改状态栏底色，避免白底白字');
  assert.match(open, /isAppearanceLightStatusBars/, '要按页面明暗设状态栏图标色');
  assert.match(open, /UI_MODE_NIGHT|uiMode/, '状态栏配色要跟随系统明暗模式');
  assert.match(open, /previewStatusBarRestore *= */, '进入预览要保存原状态栏配色以便恢复');
  assert.match(open, /pageBg|outer.setBackgroundColor/, '覆盖层背景要跟随页面明暗，不能写死浅色');
});

test('关闭预览恢复进入前的状态栏配色', () => {
  const body = shell.slice(shell.indexOf('private fun closeArtifactPreview'));
  assert.match(body.slice(0, 500), /previewStatusBarRestore/,
    '关闭时要调用保存的恢复逻辑，还原状态栏');
});

test('其他文件用 App 内 DownloadManager 真下载，不再 ACTION_VIEW 打开网页', () => {
  assert.match(shell, /DownloadManager/, 'NativeShell 必须用系统 DownloadManager');
  assert.match(shell, /downloadArtifact/, 'NativeShell 必须实现 downloadArtifact');
  assert.match(actions, /fun showArtifactPreview/, 'ShellActions 必须声明预览入口');
  assert.match(actions, /fun downloadArtifact/, 'ShellActions 必须声明下载入口');
});

test('预览层打开时阻止 MainActivity 画布手势抢走滑动', () => {
  assert.match(shell, /previewOverlayOpen|previewOpen/, '必须有预览层打开状态');
  const body = shell.slice(shell.indexOf('fun panelSideFor'))
  assert.match(body.slice(0, 400), /previewOverlayOpen[\s\S]{0,120}return 0/,
    '预览层打开时 panelSideFor 必须返回 0，交出手势给预览 WebView');
});

test('预览层纳入返回键优先级', () => {
  const body = shell.slice(shell.indexOf('fun handleBack'))
  assert.match(body.slice(0, 400), /previewOverlayOpen[\s\S]{0,200}closeArtifactPreview/,
    'handleBack 必须先处理预览层关闭');
});

test('Artifact 数据类带 sessionId/index，预览 URL 透传 diff 坐标', () => {
  const models = read(D + 'Models.kt');
  assert.match(models, /val sessionId: String/, 'Artifact 必须有 sessionId 字段');
  assert.match(models, /val index: Int/, 'Artifact 必须有 index 字段');
  const rightBody = right.slice(right.indexOf('private fun artifactRow'));
  assert.match(rightBody, /sessionId/, '预览 URL 必须带 sessionId');
  assert.match(rightBody, /index/, '预览 URL 必须带 index');
  assert.match(rightBody, /seq=/, '预览 URL 必须带 seq');
  assert.match(right, /CHANGES_DIFF_PATH/, '必须声明 diff 端点常量供后端对齐');
});
