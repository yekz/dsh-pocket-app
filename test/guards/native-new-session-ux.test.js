// 新建会话 UX 的跨层接线守卫：数据侧回标题并即时广播；Kotlin 补项目名、耗时归属门、乐观行与键盘。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8');
const bodyOf = (source, signature) => {
  const at = source.indexOf(signature);
  if (at < 0) return '';
  const end = source.indexOf('\n  }\n', at);
  return end < 0 ? source.slice(at) : source.slice(at, end + 4);
};

test('新建会话端点回传工作区标题，并走即时广播', () => {
  const handler = read('lib/native-new-session.mjs');
  assert.match(handler, /sendJson\(res, 200, \{ ok: true, sessionId, workspaceTitle \}\)/, '回包要带标题');
  const index = read('lib/index.js');
  const block = index.slice(index.indexOf('createNewSessionHandler'));
  assert.match(block, /touchNow\(\)/, '建会话必须绕开合并窗口立刻推送');
  assert.match(block, /workspaceTitleOf:/, '标题从工作区注册表取');
  assert.match(read('lib/sessions.mjs'), /function touchNow\(/, '会话中枢要有即时广播入口');
});

test('Rust 桥把工作区标题一起回给 Kotlin', () => {
  const lib = read('app/src-tauri/src/lib.rs');
  assert.match(lib, /value\.get\("workspaceTitle"\)/, '端点回包里的标题要被读出来');
  const bridgeFn = bodyOf(read('app/src-tauri/src/native_bridge.rs'), 'Method::NewSession => {');
  assert.match(bridgeFn, /"workspaceTitle": title/, '桥回包要带标题');
});

test('新建会话后抽屉立刻补行、输入框聚焦，耗时只认当前会话', () => {
  const shell = read('app/src-tauri/android/native/NativeShell.kt');
  const fn = bodyOf(shell, 'override fun newSession(');
  assert.match(fn, /workspaceTitle/, '壳要读回包里的标题');
  assert.match(fn, /requestSync\("sessions", serverId, immediate = true\)/, '回包后经同步协调器立刻重拉快照');
  assert.match(fn, /focusForNewSession/, '新会话打开后拉起键盘');
  const chat = read('app/src-tauri/android/native/NativeChatView.kt');
  assert.match(chat, /fun focusForNewSession\(\)/, '聊天页要有新建专用聚焦入口');
  assert.match(bodyOf(chat, 'private fun elapsedText('), /belongsTo\(renderedSessionId\)/, '耗时必须按会话归属取');
  assert.match(bodyOf(chat, 'private fun updateSummaryElapsed('), /stripProjectName\(renderedSessionId\)/, '空闲时左侧显示项目名');
  assert.match(read('app/src-tauri/android/native/ShellActions.kt'), /fun stripProjectName\(/, '视图接口要暴露项目名读取');
});
