// P3 守卫：原生模式切原生主动展示聊天 View，React 聊天页已整段删除。
// 本仓无 JVM，Kotlin 逻辑靠 MuMu 真机验证；这里钉住结构接线。
// 改动前先读 docs/superpowers/specs/2026-11-20-native-chat-data-plane-design.md §7。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const read = (p) => {
  try { return readFileSync(new URL(p, root), 'utf8'); } catch { return ''; }
};

const shell = nativeSource();
const main = read('app/src/main.js');

test('切原生落地本地聊天页时主动展示原生聊天 View', () => {
  const fn = shell.slice(shell.indexOf('private fun writeViewMode'));
  const end = fn.indexOf('\n  }');
  const body = end > 0 ? fn.slice(0, end) : fn;
  assert.match(body, /chatView\?\.show\(\)/, 'writeViewMode 原生落地要主动 show');
});

test('原生聊天页压在 WebView 上、但在顶栏与抽屉之下', () => {
  // 加到 host 末尾会盖住顶栏、抽屉、设置与提问弹层（真机实测「底栏任务和抽屉里的弹层被原生盖住」）。
  assert.match(shell, /host\.addView\(\s*chat,\s*0,/, '聊天页要插在 0 号位');
});

test('切回网页要收起原生聊天 View', () => {
  // 原生页盖在 WebView 上面，show() 还把 WebView 设成 INVISIBLE；
  // 切网页不 close 的话画面还是原生页，用户报「原生模式切不回网页」。
  const fn = shell.slice(shell.indexOf('private fun writeViewMode'));
  const end = fn.indexOf('\n  }');
  const body = end > 0 ? fn.slice(0, end) : fn;
  assert.match(body, /if \(mode == "web"\) \{[\s\S]{0,120}?chatView\?\.close\(\)/, '切网页必须 close 原生页');
});

test('原生模式空闲不再预热 React chat.jsx', () => {
  assert.doesNotMatch(main, /原生模式空闲预热/);
  assert.doesNotMatch(main, /const prewarmChat = \(\) => \{ void import\('\.\/chat\.jsx'\) \}/);
});

test('openChatView 原生模式早返回，网页端不再有 React chat.jsx 可挂', () => {
  const start = main.indexOf('async function openChatView');
  assert.ok(start > 0, '要找到 openChatView');
  const rest = main.slice(start);
  const end = rest.indexOf('\n}');
  const body = end > 0 ? rest.slice(0, end) : rest;
  assert.match(body, /viewModeStore\.get\(\) === 'native'/, '要按原生模式早返回');
  assert.match(body, /showView\('chat'\);\s*return/, '原生模式只切本地视图并早返回');
  assert.doesNotMatch(main, /chat\.jsx/, 'React 聊天页已删除，main.js 不得残留引用');
  assert.doesNotMatch(main, /import\(['"]\.\/chat\.jsx['"]\)/, '不得再动态 import 已删除的聊天页');
  assert.match(main, /window\.__pocketOpenChatView\s*=\s*\(serverId, sessionId\)/,
    '原生桥必须常驻，通知弹窗在没开抽屉时也能开会话');
});
