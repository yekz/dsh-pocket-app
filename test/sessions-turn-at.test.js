// 本轮开始时刻（先红）：网页端计时锚在 turn/start，app 过去只能拿 lastPromptAt 代替，
// 中途插话会把 app 的计时清零（12:02:45 插一句，app 从 9 分掉回 1 分）。
// 这里钉住插件在 turn/start 记下起点、turn/end 清掉，并经 /sessions 下发给壳。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createNotifyHub } from '../lib/notify.mjs';
import { buildIndex } from '../lib/sessions.mjs';

const SID = 'sess-1';
const session = (extra = {}) => ({ id: SID, header: { id: SID, ...extra } });

function hubWith(clock = () => 1_000, sent = []) {
  return createNotifyHub({ sendNative: (item) => sent.push(item), clock });
}

test('turn/start 记下事件时刻，listSignals 带 turnAt', () => {
  const hub = hubWith();
  hub.onSessionEvent(session(), { type: 'turn/start', time: 1_700_000_000_000, data: { turn: 3 } });
  assert.equal(hub.listSignals()[SID].turnAt, 1_700_000_000_000, '起点就是这个回合的开始时刻');
});

test('turn/start 没带 time 时退回本机时钟，不写 0', () => {
  const hub = hubWith(() => 4_242);
  hub.onSessionEvent(session(), { type: 'turn/start', data: { turn: 1 } });
  assert.equal(hub.listSignals()[SID].turnAt, 4_242, '缺时间戳也要有起点，否则壳只能回退 promptAt');
});

test('turn/end 清掉 turnAt，下一轮重新记', () => {
  const hub = hubWith();
  hub.onSessionEvent(session(), { type: 'turn/start', time: 100, data: { turn: 1 } });
  hub.onSessionEvent(session(), { type: 'turn/end', time: 200, data: { turn: 1, reason: { kind: 'completed' } } });
  assert.equal(hub.listSignals()[SID].turnAt, 0, '回合结束就不再有本轮起点');
  hub.onSessionEvent(session(), { type: 'turn/start', time: 300, data: { turn: 2 } });
  assert.equal(hub.listSignals()[SID].turnAt, 300, '下一轮按新起点算');
});

test('buildIndex 把信号里的 turnAt 透成会话行字段', () => {
  const at = 1_700_000_123_000;
  const index = buildIndex({
    now: at + 90_000,
    summaries: [{ sessionId: SID, updatedAt: at, running: true }],
    workspaces: [],
    archivedIds: [],
    pinnedIds: [],
    signals: { [SID]: { waiting: '', kind: '', error: '', turnAt: at } },
  });
  const row = index.workspaces[0].sessions[0];
  assert.equal(row.turnAt, at, '壳按这一行道出本轮起点');
  assert.equal(row.running, true, '行仍在进行中');
});

test('没有信号时 turnAt 是 0，壳自行回退（不编一个数）', () => {
  const index = buildIndex({
    now: 1_000,
    summaries: [{ sessionId: SID, updatedAt: 900, running: false }],
    workspaces: [],
    archivedIds: [],
    pinnedIds: [],
    signals: {},
  });
  assert.equal(index.workspaces[0].sessions[0].turnAt, 0, '拿不到起点就留 0');
});
