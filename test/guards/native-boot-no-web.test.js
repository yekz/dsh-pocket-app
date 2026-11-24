// 原生模式冷启动不加载网页（先红）。
// 目标：NavTarget 与中继目标照常下发，WebView 只跳过真正 navigate。
// 首次切网页模式必须清除开关，否则网页永远打不开。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const rust = read('app/src-tauri/src/lib.rs');
const bridge = read('app/src-tauri/src/native_bridge.rs');
const shell = read('app/src-tauri/android/native/NativeShell.kt');

test('Rust 有导航抑制开关，且在 navigate 之前检查', () => {
  assert.match(rust, /SUPPRESS_WEB_NAV/, '要有进程级开关');
  const at = rust.indexOf('webview.navigate(target)');
  assert.ok(at > 0, '找不到导航调用');
  const before = rust.slice(Math.max(0, at - 500), at);
  assert.match(before, /if SUPPRESS_WEB_NAV\.load\(/, 'navigate 前必须检查开关');
  assert.match(rust, /push_event\("nav"/, '导航权威 still 必须照常下发，中继目标才有着落');
});

test('桥暴露开关，且 Kotlin 在原生启动与切网页时成对调用', () => {
  assert.match(bridge, /"shell\.suppressWebNav"/, 'Rust 要注册路由');
  assert.match(shell, /suppress\\":true/, '原生启动要置位');
  assert.match(shell, /suppress\\":false/, '切网页模式要清除');
});
