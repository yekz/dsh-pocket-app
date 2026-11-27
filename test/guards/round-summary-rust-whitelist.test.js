// 原生摘要端点同值：插件、Kotlin 与代理短路路径一致。
// 网页侧流式 IPC 桥和 Rust 白名单已随 React 聊天页删除；原生侧由 Kotlin 直连同一 HTTP 端点。
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (p) => readFileSync(`${root}/${p}`, 'utf8');

test('插件、Kotlin 与代理的摘要端点路径同值', () => {
  const plugin = read('lib/native/round-summary.mjs');
  const path = plugin.match(/export const NATIVE_ROUND_SUMMARY_PATH = '([^']+)'/)?.[1];
  assert.equal(path, '/__dsh-pocket/native/round-summary', '插件必须声明摘要端点');
  assert.ok(read('app/src-tauri/android/native/NativeStreamClient.kt').includes(path), 'Kotlin 端点常量同值');
  assert.match(read('lib/proxy.mjs'), /NATIVE_ROUND_SUMMARY_PATH/, '代理短路必须引用同一端点常量');
});
