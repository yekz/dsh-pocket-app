// 数据面分波守卫：首波只发必需项（流 + 历史），统计/队列/模型/轮询等流连上再发。
// 根因见 docs/方案/2026-11-23-冷启动网络与数据同步链路优化.md §2.2。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const view = readNative('NativeChatView.kt');
const ctrl = readNative('ChatSessionController.kt');

const bodyOf = (src, startSig, endSig) => {
  const s = src.indexOf(startSig);
  if (s < 0) return '';
  const e = src.indexOf(endSig, s);
  return e < 0 ? src.slice(s) : src.slice(s, e);
};

test('控制器有启动阶段状态机与重试上限', () => {
  assert.match(ctrl, /enum class StartupPhase \{ WAIT_READY, WAVE1, WAVE2, STEADY \}/, '四个阶段齐全');
  assert.match(ctrl, /MAX_WAVE1_TRIES/, '历史首波重试要有上限，不能无限发');
  assert.match(ctrl, /fun retryHistory\(\): Boolean/, '历史失败由控制器判是否重试');
});

test('connect 首波只起流与历史，不再直接拉统计/队列/模型', () => {
  const connect = bodyOf(view, 'fun connect()', 'private fun loadWave2()');
  assert.ok(connect.length > 0, '要找到 connect 切片');
  assert.match(connect, /enterWave1\(\)/, 'enterWave1 要被引擎调用');
  assert.match(connect, /loadHistory\(\)/, '历史是 WAVE1 必需项');
  for (const call of ['loadStats()', 'loadQueue()', 'loadCurrentModel()', 'startCardPoll()', 'startStatsPoll()', 'startQueuePoll()']) {
    assert.ok(!connect.includes(call), `connect 不得直接调 ${call}，那是 WAVE2`);
  }
});

test('WAVE2 在流连上后才推进', () => {
  const onState = bodyOf(view, 'private fun onState(', '// ---- 历史 ----');
  assert.ok(onState.length > 0, '要找到 onState 切片');
  assert.match(onState, /enterWave2\(\)/, 'CONNECTED 时推进到 WAVE2');
  const second = bodyOf(view, 'private fun loadWave2()', 'private fun state(');
  for (const call of ['loadStats()', 'loadQueue()', 'loadCurrentModel()', 'startCardPoll()', 'startStatsPoll()', 'startQueuePoll()']) {
    assert.ok(second.includes(call), `WAVE2 要调 ${call}`);
  }
});

test('历史失败回滚并重试，ok 为假不算成功', () => {
  const hist = bodyOf(view, 'private fun loadHistory()', 'private fun renderHistory(');
  assert.match(hist, /retryHistory\(\)/, '失败要问控制器是否重试');
});
