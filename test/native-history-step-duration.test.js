// 历史工具行的耗时口径：用宿主 step 事件算执行时长，长间隔不当执行时间。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createNativeHistory,
  deriveTurns,
  stepDurationByKey,
  DURATION_VERSION,
  MAX_TOOL_GAP_MS,
  NATIVE_HISTORY_PATH,
} from '../lib/native/history.mjs';

const call = (time, step = 2) => ({
  type: 'tool/call', seq: 1, time,
  data: { turn: 1, step, name: 'bash', callId: 'c1', arguments: { command: 'ls' } },
});
const result = (time) => ({
  type: 'tool/result', seq: 3, time,
  data: { message: { name: 'bash', toolCallId: 'c1', content: [] } },
});
const stepStart = (time, step = 2) => ({
  type: 'step/start', seq: 0, time, data: { turn: 1, step },
});
const stepEnd = (time, step = 2) => ({
  type: 'step/end', seq: 4, time, data: { turn: 1, step },
});
const blockOf = (events) => deriveTurns(events)[0].blocks.find((b) => b.callId === 'c1');

test('stepDurationByKey 按 turn 与 step 配对起止事件', () => {
  const map = stepDurationByKey([
    stepStart(1000), { type: 'step/end', seq: 2, time: 2500, data: { turn: 1, step: 2 } },
  ]);
  assert.equal(map.get('1:2'), 1500);
  assert.equal(map.size, 1);
});

test('有 step 时长时，工具行用执行时长而不是结果落盘时刻', () => {
  const block = blockOf([stepStart(1000), call(1200), result(1_800_000), stepEnd(2500)]);
  assert.equal(block.startMs, 1200);
  assert.equal(block.endMs, 2700, '1200 + 1500，末尾五小时的等待不算执行时间');
});

test('没有 step、间隔短时沿用结果事件时间', () => {
  const block = blockOf([call(1000), result(2500)]);
  assert.equal(block.endMs, 2500);
});

test('没有 step、间隔超长时清空 endMs，Kotlin 不画一万多秒', () => {
  const block = blockOf([call(1000), result(1000 + MAX_TOOL_GAP_MS + 1000)]);
  assert.equal(block.endMs, 0, 'endMs=0 走不到 Kotlin 的时长分支');
});

test('回包带时长口径版本，旧缓存页据此失效重拉', async () => {
  const apiProxy = {
    sessions: {
      history() {
        return { result: { ok: true, value: { events: [] } } };
      },
    },
  };
  const res = {
    writeHead() {},
    end(body) { this.body = String(body); },
  };
  await createNativeHistory({
    ctx: { get: (name) => (name === 'apiProxy' ? apiProxy : null) },
  }).handleRequest({ url: NATIVE_HISTORY_PATH + '?sessionId=s1&limit=3' }, res);
  assert.equal(JSON.parse(res.body).durationVersion, DURATION_VERSION);
});
