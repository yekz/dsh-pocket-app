// diag 广播不能被主线程 WebView 长任务堵住（广播五分钟不派发），
// 接收器必须注册在独立 HandlerThread 上。守卫钉住这条，防止合并回退。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8');
const lineWith = (text, needle) => text.split('\n').find((l) => l.includes(needle)) || '';

test('diag 接收器注册到独立 HandlerThread，UI 动作仍留主线程', () => {
  const patch = read('tools/patch-android-gradle.mjs');
  assert.match(patch, /HandlerThread\("dsh-diag"\)/, '要有专用 diag 线程');
  assert.match(lineWith(patch, 'registerReceiver(navStateReceiver'), /diagHandler/, 'NAVSTATE 必须在 diag 线程');
  assert.doesNotMatch(lineWith(patch, 'registerReceiver(uiStateReceiver'), /diagHandler/, 'UISTATE 读 WebView.url，留主线程');
  // 会动 UI 的接收器不能挪走，否则真机上点了没反应 / 崩溃语义变了。
  assert.doesNotMatch(lineWith(patch, 'registerReceiver(openSessionReceiver'), /diagHandler/, 'OPEN 动 UI，留主线程');
  assert.doesNotMatch(lineWith(patch, 'registerReceiver(crashPageReceiver'), /diagHandler/, 'CRASHPAGE 动 UI，留主线程');
  assert.doesNotMatch(lineWith(patch, 'registerReceiver(crashTestReceiver'), /diagHandler/, 'CRASHTEST 故意抛异常，留主线程');
  assert.match(patch, /NAVSTATE（JNI 同步取权威，会阻塞）走 diagHandler/, '注释要写清为什么只有 NAVSTATE 换线程');
  assert.match(patch, /diagThread\.quit\(\)/, 'onDestroy 要收线程');
});
