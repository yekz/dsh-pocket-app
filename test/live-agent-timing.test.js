// 智能体团队时长（先红）：不能用 catalog 的 createdAt 冒充运行时长。
// 同一批 fork 出来的子代理创建时刻相同，显示出来就是一排一样的「5小时46分钟」。
// 口径照 DSH 自己的子代理面板：settledMs + 活跃 turn 区间，数据就在已有的 list 摘要里。

import test from 'node:test';
import assert from 'node:assert/strict';

import { childTimingTotals, summarizeAgents } from '../lib/live.mjs';

const catalog = [
  { id: 'a', label: '甲', createdAt: 1000 },
  { id: 'b', label: '乙', createdAt: 1000 },
  { id: 'c', label: '丙', createdAt: 1000 },
];
const now = 2_000_000;

function summaries(overrides = {}) {
  const rows = [
    { sessionId: 'a', projections: { values: { subagentTiming: { settledMs: 60_000, active: { since: 1_900_000, through: 1_910_000 } } } } },
    { sessionId: 'b', projections: { values: { subagentTiming: { settledMs: 0, active: { since: 1_800_000, through: 1_805_000 } } } } },
    { sessionId: 'c', projections: { values: {} } },
  ];
  return rows.map((row) => ({ ...row, ...(overrides[row.sessionId] ?? {}) }));
}

test('同一个 createdAt 的子代理按各自活跃时长算出不同读数', () => {
  const timings = childTimingTotals(summaries(), catalog, new Set(['a']), now);
  assert.equal(timings.get('a'), 60_000 + (now - 1_900_000), '在跑的算到当前时刻');
  assert.equal(timings.get('b'), 5_000, '已收工的只算已结束的活跃区间');
  assert.equal(timings.has('c'), false, '没有 timing 投影的不造数');
});

test('读不到或数值不合法时给 null，不拿 createdAt 冒充运行时长', () => {
  const timings = childTimingTotals(
    summaries({
      a: { projections: { values: { subagentTiming: { settledMs: 'x' } } } },
      b: { projections: { values: { subagentTiming: {} } } },
    }),
    catalog, new Set(['a']), now,
  );
  assert.equal(timings.get('a') ?? null, null);
  assert.equal(timings.get('b') ?? null, null);
});

test('summarizeAgents 把 activeMs 带进 members，null 表示没读到', () => {
  const timings = childTimingTotals(summaries(), catalog, new Set(['a']), now);
  const out = summarizeAgents({ catalog, runningIds: new Set(['a']), timings });
  const byId = new Map(out.members.map((m) => [m.id, m]));
  assert.equal(byId.get('a').activeMs, timings.get('a'));
  assert.equal(byId.get('b').activeMs, 5000);
  assert.equal(byId.get('c').activeMs, null, '没读到的成员要显式 null');
});

test('没有 timings 入参时全部 null，旧调用方不被拖红', () => {
  const out = summarizeAgents({ catalog, runningIds: new Set(['a']) });
  assert.ok(out.members.every((m) => m.activeMs === null));
});
