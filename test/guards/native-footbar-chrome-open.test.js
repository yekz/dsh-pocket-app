// 底栏隐藏守卫：原生聊天页实际打开时就收两端按钮，不只看 bootstrap.viewMode。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = new URL('../../', import.meta.url);
const shell = readFileSync(new URL('app/src-tauri/android/native/NativeShell.kt', root), 'utf8');

test('有统一同步函数，按聊天页实际开合收放底栏两端', () => {
  assert.match(shell, /private fun syncFootChrome\(/, '要有统一同步入口');
  const body = shell.slice(shell.indexOf('private fun syncFootChrome('), shell.indexOf('private fun syncFootChrome(') + 500);
  assert.match(body, /chatView\?\.open == true/, '聊天页开着就隐藏');
  assert.match(body, /bootstrap\.viewMode == "native"/, '原生模式也隐藏');
  assert.match(body, /setNativeChrome\(/, '落到 FootBarView');
});

test('聊天页 show/close 都会同步底栏', () => {
  // NativeChatView 的 open 由 show/close 维护；壳在每个调用点之后同步底栏。
  const calls = [...shell.matchAll(/chatView\?\.(show|close)\(\)/g)];
  assert.ok(calls.length >= 4, '壳里有多个 show/close 调用点');
  for (const m of calls) {
    const after = shell.slice(m.index, m.index + 160);
    assert.match(after, /syncFootChrome\(\)/, m[0] + ' 之后要同步底栏');
  }
});
