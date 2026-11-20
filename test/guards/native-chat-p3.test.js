// P3 守卫：原生模式切原生主动展示聊天 View，且页内不再挂载 React chat.jsx。
// 本仓无 JVM，Kotlin 逻辑靠 MuMu 真机验证；这里钉住结构接线。
// 改动前先读 docs/superpowers/specs/2026-11-20-native-chat-data-plane-design.md §7。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (p) => {
  try { return readFileSync(new URL(p, root), 'utf8'); } catch { return ''; }
};

const shell = read('app/src-tauri/android/native/NativeShell.kt');
const main = read('app/src/main.js');

test('切原生落地本地聊天页时主动展示原生聊天 View', () => {
  const fn = shell.slice(shell.indexOf('private fun writeViewMode'));
  const end = fn.indexOf('\n  }');
  const body = end > 0 ? fn.slice(0, end) : fn;
  assert.match(body, /chatView\?\.show\(\)/, 'writeViewMode 原生落地要主动 show');
});

test('原生模式空闲不再预热 React chat.jsx', () => {
  assert.doesNotMatch(main, /原生模式空闲预热/);
  assert.doesNotMatch(main, /const prewarmChat = \(\) => \{ void import\('\.\/chat\.jsx'\) \}/);
});

test('openChatView 原生模式早返回，不 import 也不挂 React chat.jsx', () => {
  const start = main.indexOf('async function openChatView');
  assert.ok(start > 0, '要找到 openChatView');
  const rest = main.slice(start);
  const end = rest.indexOf('\n}');
  const body = end > 0 ? rest.slice(0, end) : rest;
  assert.match(body, /viewModeStore\.get\(\) === 'native'/, '要按原生模式早返回');
  const ret = body.indexOf('return');
  const imp = body.indexOf("import('./chat.jsx')");
  assert.ok(ret > 0 && imp > 0 && ret < imp, '原生模式 return 要在 React import 之前');
});
