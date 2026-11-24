// 切会话就绪门：目标要对上本次会话，且落地即唤醒，不再空等 700ms 轮询（先红）。
// 真机现象：hostRelayReady 是上一会话留下的布尔，show() 立刻 connect 就带着旧目标发首波，
// SSE/历史吃 503；nav 到了也只等下一次 700ms 轮询才起流。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

const all = nativeSource();
const view = readNative('NativeChatView.kt');
const shell = readNative('NativeShell.kt');

const bodyOf = (src, sig, end) => {
  const s = src.indexOf(sig);
  if (s < 0) return '';
  const e = end ? src.indexOf(end, s) : -1;
  return e < 0 ? src.slice(s) : src.slice(s, e);
};

test('ShellActions 暴露按会话判就绪的方法', () => {
  assert.match(readNative('ShellActions.kt'), /fun lineRelayReadyFor\(sessionId: String\): Boolean/,
    '接口要能判「当前导航目标属于这条会话」，不是只看一个布尔');
  assert.match(shell, /override fun lineRelayReadyFor\(sessionId: String\): Boolean/, '壳要实现按会话就绪');
});

test('connect 门禁用按会话就绪判定', () => {
  const gate = bodyOf(view, 'private val connectRetry', 'fun close()');
  assert.ok(gate.length > 0, '要找到就绪门切片');
  assert.match(gate, /lineRelayReadyFor\(/, '重试门要判目标属于当前会话，旧会话的 true 不能放行');
  const connect = bodyOf(view, 'fun connect()', 'private fun loadWave2');
  assert.match(connect, /lineRelayReadyFor\(/, 'connect 自己也要判，show() 直接进来时不能被旧目标放行');
});

test('nav 事件落地即唤醒聊天页，不等 700ms 轮询', () => {
  const nav = bodyOf(shell, 'private fun applyNav', 'private companion object');
  assert.ok(nav.length > 0, '要找到 applyNav 切片');
  assert.match(nav, /relayReadyForSession\s*=/, 'nav 事件记下目标属于哪条会话');
  assert.match(nav, /onNavTargetReady\(/, 'nav 落地要主动唤醒聊天页起流');
  assert.match(nav, /runOnUiThread/, '唤醒必须回主线程，connect 会动 View');
});

test('聊天页有 nav 唤醒入口：撤掉轮询立刻 connect', () => {
  assert.match(view, /fun onNavTargetReady\(sessionId: String\)/, '要有唤醒入口');
  const fn = bodyOf(view, 'fun onNavTargetReady', 'fun close()');
  assert.match(fn, /removeCallbacks\(connectRetry\)/, '唤醒时撤掉旧轮询，避免重复起流');
  assert.match(fn, /connect\(\)/, '唤醒后立即 connect');
});
