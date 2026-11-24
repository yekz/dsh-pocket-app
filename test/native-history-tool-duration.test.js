// 历史工具行的耗时口径：job 计时优先，调用到结果的墙钟差兜底，跨 step 的迟到结果不画。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createNativeHistory,
  deriveTurns,
  jobDurationByCallId,
  DURATION_VERSION,
  MAX_TOOL_GAP_MS,
  NATIVE_HISTORY_PATH,
} from '../lib/native/history.mjs';

const call = (time, { step = 2, callId = 'c1' } = {}) => ({
  type: 'tool/call', seq: 1, time,
  data: { turn: 1, step, name: 'bash', callId, arguments: { command: 'ls' } },
});
const result = (time, { step = 2, callId = 'c1' } = {}) => ({
  type: 'tool/result', seq: 3, time,
  data: { turn: 1, step, message: { name: 'bash', toolCallId: callId, content: [] } },
});
const stepStart = (time, step = 2) => ({
  type: 'step/start', seq: 0, time, data: { turn: 1, step },
});
const stepEnd = (time, step = 2) => ({
  type: 'step/end', seq: 4, time, data: { turn: 1, step },
});
const jobRegistered = (callId, startedAt, jobId = 'j1') => ({
  type: 'job/registered', seq: 5, time: startedAt,
  data: { jobId, toolCall: { callId }, startedAt, kind: 'bash' },
});
const jobSettled = (callId, startedAt, finishedAt, jobId = 'j1') => ({
  type: 'job/settled', seq: 6, time: finishedAt,
  data: { jobId, toolCall: { callId }, startedAt, finishedAt, status: 'completed' },
});
const blockOf = (events, callId = 'c1') => (
  deriveTurns(events)[0].blocks.find((b) => b.callId === callId)
);

test('jobDurationByCallId 按 jobId 配对起止事件', () => {
  const map = jobDurationByCallId([
    jobRegistered('c1', 1000, 'j1'),
    jobRegistered('c2', 2000, 'j2'),
    jobSettled('c2', 2000, 2600, 'j2'),
    jobSettled('c1', 1000, 2500, 'j1'),
  ]);
  assert.equal(map.get('c1'), 1500);
  assert.equal(map.get('c2'), 600);
  assert.equal(map.size, 2);
});

test('同一 step 的两个工具各报自己的耗时，不共用 step 区间', () => {
  const turns = deriveTurns([
    stepStart(1000),
    call(1200, { callId: 'c1' }), result(1400, { callId: 'c1' }),
    call(1500, { callId: 'c2' }), result(1900, { callId: 'c2' }),
    stepEnd(3000),
  ]);
  const blocks = turns[0].blocks.filter((b) => b.callId);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].endMs, 1400, '第一个工具跑 200 ms');
  assert.equal(blocks[1].endMs, 1900, '第二个工具跑 400 ms，不是 step 的 1800 ms');
});

test('job 计时优先：结果落到后续 step 仍显示真实执行时长', () => {
  const block = blockOf([
    stepStart(1000),
    jobRegistered('c1', 1200),
    call(1200),
    jobSettled('c1', 1200, 2500),
    result(1_800_000, { step: 3 }),
  ]);
  assert.equal(block.startMs, 1200);
  assert.equal(block.endMs, 2500, 'job 记录 1300 ms，不取迟到结果和 step 区间');
});

test('没有 job 时沿用调用到结果的墙钟差', () => {
  const block = blockOf([call(1000), result(2500)]);
  assert.equal(block.endMs, 2500);
});

test('跨 step 的迟到结果不画，哪怕间隔未超阈值', () => {
  const block = blockOf([call(1000), result(4000, { step: 3 })]);
  assert.equal(block.endMs, 0, '结果落在另一个 step，墙钟差不是执行时间');
});

test('没有 job 且间隔超长时不画', () => {
  const block = blockOf([call(1000), result(1000 + MAX_TOOL_GAP_MS + 1000)]);
  assert.equal(block.endMs, 0);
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
