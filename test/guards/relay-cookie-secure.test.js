import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('回环口是 http，带 Secure 的 cookie 必须摘掉标记否则浏览器直接丢', () => {
  // 实测：中转/内网把页面送到 http://127.0.0.1:47821，上游下发的
  // set-cookie: dsh_pocket_token=...; Secure 在 http 源上会被 WebView 丢掉。
  // 丢掉之后每个请求都得重新握手，表现就是页面停在「正在进入…」。
  const relay = read('app/src-tauri/android/native/LineRelay.kt');
  assert.match(relay, /private fun relaxCookie\(/, '要有一个专门处理 cookie 属性的函数');
  const fn = relay.slice(relay.indexOf('private fun relaxCookie('));
  assert.match(fn.slice(0, 700), /secure/, '要识别 Secure');
  assert.match(fn.slice(0, 700), /domain/, '要识别 Domain');
});

test('改写响应头时把 set-cookie 过一遍 relaxCookie', () => {
  const relay = read('app/src-tauri/android/native/LineRelay.kt');
  const fn = relay.slice(relay.indexOf('private fun rewriteResponse('));
  const body = fn.slice(0, 1200);
  assert.match(body, /"set-cookie"/, '要认 set-cookie');
  assert.match(body, /relaxCookie\(/, 'set-cookie 要过 relaxCookie');
});

test('换电脑前清掉 WebView 的 HTTP 缓存', () => {
  const shell = read('app/src-tauri/android/native/NativeShell.kt');
  assert.match(shell, /private fun dropStalePageCache\(\)/, '要有清缓存的函数');
  assert.match(shell, /clearCache\(true\)/, '必须连磁盘缓存一起清，clearCache(false) 只清内存');
  const fn = shell.slice(shell.indexOf('fun openSession(serverId: String, sessionId: String)'));
  assert.match(fn.slice(0, 1200), /if \(crossMachine\) dropStalePageCache\(\)/, '换电脑才清，同机切会话不清');
});
