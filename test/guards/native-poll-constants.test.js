// 轮询节拍只归控制器，View 不再留同名死常量；过时注释也要改成当前态。
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (p) => readFileSync(`${root}/${p}`, 'utf8');

test('轮询间隔常量只在 ChatSessionController 定义', () => {
  const view = read('app/src-tauri/android/native/NativeChatView.kt');
  assert.doesNotMatch(view, /STATS_POLL_MS/, 'NativeChatView 不再声明统计轮询间隔');
  assert.doesNotMatch(view, /QUEUE_POLL_MS/, 'NativeChatView 不再声明排队轮询间隔');
  const ctrl = read('app/src-tauri/android/native/ChatSessionController.kt');
  assert.match(ctrl, /STATS_POLL_MS\s*=/, '控制器持有统计轮询间隔');
  assert.match(ctrl, /QUEUE_POLL_MS\s*=/, '控制器持有排队轮询间隔');
});

test('原生端不再用「SSOT 守卫不扫 .kt / 只扫 lib」的过期说法', () => {
  const stream = read('app/src-tauri/android/native/NativeStreamClient.kt');
  assert.doesNotMatch(stream, /SSOT 守卫只扫 lib/, '已有跨语言端点守卫，注释应写当前态');
  const shellGuard = read('test/guards/native-shell.test.js');
  assert.doesNotMatch(shellGuard, /SSOT 守卫不扫 \.kt/, '该守卫本身就在比对 Kotlin');
});
