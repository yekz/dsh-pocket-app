// 同目标切会话复用 SSE 连接（先红）：流是全宿主共享的，帧按 sessionId 过滤，
// 换会话不必掐掉 TCP + 上游重建（真机每切一次都重连，SSE 首帧慢半拍）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const stream = readNative('NativeStreamClient.kt');
const view = readNative('NativeChatView.kt');

function bodyOf(source, signature, endSig) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数：' + signature);
  const open = source.indexOf('{', start + signature.length);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error('函数没有闭合：' + signature);
}

test('SSE 客户端暴露连接是否活着', () => {
  assert.match(stream, /@Volatile private var connected/, '要有连接状态布尔');
  assert.match(stream, /fun isLive\(port: Int\): Boolean/, '要能查「这条端口上的流是否还连着」');
  const once = bodyOf(stream, 'private fun connectOnce');
  assert.match(once, /connected = true/, '连上要置位');
  const start = bodyOf(stream, 'fun start(port: Int)');
  assert.match(start, /connected = false/, 'start 要清状态，避免复用判定读到旧值');
});

test('connect 复用活着的流，只在没有活流时 start', () => {
  const connect = bodyOf(view, 'fun connect()', 'private fun loadWave2');
  assert.match(connect, /isLive\(/, 'connect 要先问流是否活着');
  const liveAt = connect.indexOf('isLive(');
  const startAt = connect.indexOf('streamClient.start(');
  assert.ok(liveAt >= 0 && startAt > liveAt, '先判活流再决定 start，start 在判定之后');
  // 复用时 CONNECTED 不会再响，必须自己推进 WAVE2，否则轮询与统计不起。
  assert.match(connect, /enterWave2\(\)/, '复用分支要手动推进 WAVE2');
});

test('换会话不无条件掐流', () => {
  const reset = bodyOf(view, 'private fun resetForSession()');
  assert.doesNotMatch(reset, /streamClient\.stop\(\)/, 'reset 不能无条件 stop，否则复用无从谈起');
  const close = bodyOf(view, 'fun close()');
  assert.match(close, /streamClient\.stop\(\)/, '关页仍要真正停流');
});

test('轮询合并为单一 tick，会话只对齐一次', () => {
  const ctrl = readNative('ChatSessionController.kt');
  assert.match(ctrl, /fun startAllPolls\(\)/, '要有一处统一起轮询');
  assert.match(ctrl, /fun stopAllPolls\(\)/, '要有一处统一停轮询');
  assert.match(ctrl, /POLL_TICK_MS/, '统一 tick 间隔是具名常量');
  const tick = bodyOf(ctrl, 'private val pollTick');
  assert.match(tick, /syncFromShell\(\)/, '统一 tick 里只对齐一次会话');
  assert.match(tick, /onStatsTick\(\)/, '统计 tick 由统一 ticker 驱动');
  assert.match(tick, /onQueueTick\(\)/, '队列 tick 由统一 ticker 驱动');
  assert.match(tick, /onCardTick\(\)/, '提问卡 tick 由统一 ticker 驱动');
});
