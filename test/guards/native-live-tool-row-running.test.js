// 用户反馈 2026-11-29：会话里工具在跑时不显示读秒，只有重开会话才看得到。
// 根因是 block-end 一到就把工具行收束：呼吸点灭、streaming 置假，之后 tool/result 到来前
// 这一行看起来已经结束。工具的真终点是 tool/result，不是 block-end。
// 本仓无 JVM，Kotlin 行为靠真机验证；这里钉住「谁收束工具行」这件事。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const chat = readNative('NativeChatView.kt');

const bodyOf = (source, signature) => {
  const start = source.indexOf(signature);
  if (start < 0) return '';
  const end = source.indexOf('\n  }', start);
  return end < 0 ? source.slice(start) : source.slice(start, end);
};

test('block-end 只收思考与进行中行，不收束工具行', () => {
  const blocks = bodyOf(chat, 'private fun finishBlocks(');
  assert.doesNotMatch(blocks, /finishRow\(/, 'block-end 不是工具终点，不能在这里收束');
  assert.match(blocks, /foldThought\(turn\)/, '思考仍在这里折回');
});

test('轮末与手动停止才收掉工具行', () => {
  const finish = bodyOf(chat, 'private fun finishTurn(');
  assert.match(finish, /finishToolRows\(turn\)/, '轮末收掉没等到结果的工具行');
  const abort = bodyOf(chat, 'private fun abort()');
  assert.match(abort, /finishToolRows\(turn\)/, '停止也要收');
  const helper = bodyOf(chat, 'private fun finishToolRows(');
  assert.match(helper, /turn\.toolRows\.values/, '统一按工具行集合收');
  assert.match(helper, /finishRow\(row\)/, '逐个收束');
});

test('实时工具行建好就挂上计时，不靠思考行先点亮', () => {
  const tool = bodyOf(chat, 'private fun ensureTool(');
  assert.match(tool, /ensureLiveTicking\(\)/, '建行与续参两条路都要确保秒表在走');
  const tick = bodyOf(chat, 'private fun ensureLiveTicking(');
  assert.match(tick, /if \(liveTicking\) return/, '挂表要幂等');
  assert.match(tick, /postDelayed\(liveTick/, '挂计时器');
});

test('秒表在工具行还在 stream 时继续走，不跟 busy 快照一起停', () => {
  const tick = bodyOf(chat, 'private val liveTick: Runnable');
  assert.match(tick, /streaming && !it.isBody/, '判据取工具行是否还在 stream');
  assert.match(tick, /liveToolRunning \|\|/, 'streaming 的行能独立续排');
});
