import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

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

test('换电脑不整片清 WebView 缓存：文档靠一次性参数区分，插件包靠中继本地缓存', () => {
  // 曾经用 clearCache(true) 解决「换机器后拿到上一台 HTML」。代价是整片缓存丢掉，
  // 每换一次机器就要重新取 2 MB 壳 + 7.9 MB 插件包——正是用户抱怨的「每次十来秒」。
  // 现在文档地址每拍带 dsh-pocket-nav=<n>，URL 不同就不可能命中旧文档；
  // 插件包按机器分键缓存在 PluginCache，换机器也能命中。
  const shell = nativeSource();
  const open = shell.slice(shell.indexOf('fun openSession(serverId: String, sessionId: String)'));
  const fresh = shell.slice(shell.indexOf('fun newSession(serverId: String, workspaceId: String, agentPreset: String? = null)'));
  assert.doesNotMatch(open.slice(0, 2000), /dropStalePageCache\(\)/, '换电脑不许整片清缓存');
  assert.doesNotMatch(fresh.slice(0, 2000), /dropStalePageCache\(\)/, '新建会话也不许整片清缓存');
});
