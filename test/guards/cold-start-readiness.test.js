// 冷启动就绪门守卫：首波请求必须等中继「端口 + 转发目标」都就绪才发出。
// 根因见 docs/方案/2026-11-23-冷启动网络与数据同步链路优化.md §2.1。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

const all = nativeSource();
const view = readNative('NativeChatView.kt');

const bodyOf = (src, startSig, endSig) => {
  const s = src.indexOf(startSig);
  if (s < 0) return '';
  const e = endSig ? src.indexOf(endSig, s) : -1;
  return e < 0 ? src.slice(s) : src.slice(s, e);
};

test('中继实例暴露 hasTarget，门面转发到当前实例', () => {
  const relay = readNative('LineRelay.kt');
  assert.match(relay, /fun hasTarget\(\): Boolean = target != null/, '实例要有 hasTarget');
  assert.match(relay, /fun hasTarget\(\): Boolean = current\(\)\.hasTarget\(\)/, '门面要转发');
});

test('ShellActions 暴露 lineRelayReady，壳转发到中继', () => {
  assert.match(readNative('ShellActions.kt'), /fun lineRelayReady\(\): Boolean/, '接口要有只读就绪方法');
  assert.match(readNative('NativeShell.kt'), /override fun lineRelayReady\(\): Boolean/, '壳要实现');
});

test('connect 门禁同时判端口与目标就绪', () => {
  const gate = bodyOf(view, 'private val connectRetry', 'fun close()');
  assert.ok(gate.length > 0, '要找到 connectRetry 到 close 的切片');
  assert.match(gate, /lineRelayReady\(\)/, '重试与 connect 都要判目标就绪，不能只判端口');
  assert.match(gate, /RELAY_READY_TIMEOUT_MS/, '要有超时兜底，避免后端长期不可达时永远停在连接中');
});

test('导航登记早于显示聊天页', () => {
  const shell = readNative('NativeShell.kt');
  const fn = bodyOf(shell, 'override fun openSessionInMode', 'fun archiveSession');
  assert.ok(fn.length > 0, '要找到 openSessionInMode 切片');
  const nav = fn.indexOf('openSession(serverId, sessionId)');
  const report = fn.indexOf('noteCurrentTarget(serverId, sessionId)');
  assert.ok(nav >= 0 && report >= 0, '导航与目标上报都要在');
  assert.ok(nav < report, 'openSession 必须在 noteCurrentTarget 之前，让 NavTarget 先落地');
  const reportBody = bodyOf(shell, 'fun noteCurrentTarget(', 'fun notePageSession(');
  assert.match(reportBody, /chatView\?\.show\(\)/, '原生接力仍要在目标上报里打开聊天页');
});

test('SSE 非 2xx 读错误体，文案能区分 503 原因', () => {
  const once = bodyOf(readNative('NativeStreamClient.kt'), 'private fun connectOnce', 'private fun postState');
  assert.match(once, /errorStream/, '非 2xx 要读错误体，不能只丢一个状态码');
  assert.match(once, /SSE HTTP /, '保留状态码前缀');
});

test('端口就绪但目标未就绪期间显示连接中文案', () => {
  const gate = bodyOf(view, 'private val connectRetry', 'fun close()');
  assert.match(gate, /正在连接…/, '等待目标期间要显示已有文案，不引入设计稿外的新词');
});

test('lineRelayReady 只读事件缓存，主线程不发同步桥', () => {
  const shell = readNative('NativeShell.kt');
  const fn = bodyOf(shell, 'override fun lineRelayReady()', 'override var relayPort');
  const ready = fn.length > 0 ? fn : bodyOf(shell, 'override fun lineRelayReady()', 'fun openSession');
  assert.ok(ready.length > 0, '要找到 lineRelayReady 实现');
  assert.doesNotMatch(
    ready,
    /callSync|NativeShellBridge\.call/,
    '就绪查询不许在主线程同步进桥：Rust 侧 navState 要 shared 锁，会和事件下发互等成 ANR',
  );
  assert.match(ready, /hostRelayReady|relayReadyCache/, '只读事件缓存的布尔值');

  const nav = bodyOf(shell, 'private fun applyNav', 'private companion object');
  assert.match(nav, /hostRelayReady\s*=\s*\(?relay != null/, 'nav 事件到达时更新缓存');
});
