// Timeline 工具的 session 投影 → 三界面共用的叶子任务计数与明细。
// 口径：只数叶子、组由叶子派生不重复计；retired 不进总数；状态名照抄宿主，
// 不把 active 悄悄翻成 in_progress（那会让底栏与浮窗各报一套）。

import test from 'node:test';
import assert from 'node:assert/strict';

import { emptyLive, summarizeTimeline } from '../lib/live.mjs';

/** 造一棵树：叶子写 status，组靠 children 里的 parent 指回它。 */
function leaf(id, status, extra = {}) {
  return { id, parent: null, title: id, status, done: [status === 'done' ? 1 : 0, 1], ...extra };
}

test('空投影 / 形状不对时给空时间线，不抛错', () => {
  const empty = summarizeTimeline(undefined);
  assert.equal(empty.enabled, false);
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.items, []);
  for (const bad of [null, 'x', 7, {}, { trees: 'x' }]) {
    const out = summarizeTimeline(bad);
    assert.equal(out.enabled, false);
    assert.deepEqual(out.items, []);
  }
});

test('只有叶子时：按状态分档，retired 不计入总数', () => {
  const out = summarizeTimeline({
    trees: [{
      id: 't1',
      tasks: [
        leaf('a', 'done'),
        leaf('b', 'active'),
        leaf('c', 'pending'),
        leaf('d', 'blocked'),
        leaf('e', 'paused'),
        leaf('f', 'retired'),
      ],
    }],
    activeTreeId: 't1',
  });
  assert.equal(out.enabled, true);
  assert.deepEqual(
    {
      total: out.total,
      completed: out.completed,
      inProgress: out.inProgress,
      pending: out.pending,
      blocked: out.blocked,
      paused: out.paused,
    },
    { total: 5, completed: 1, inProgress: 1, pending: 3, blocked: 1, paused: 1 },
    'retired 不算总数；pending 含 blocked 与 paused，另单列两档给文案用',
  );
});

test('父子树：组由叶子派生，不重复计数', () => {
  const out = summarizeTimeline({
    trees: [{
      id: 't1',
      tasks: [
        leaf('g', 'active'), // 组：有孩子
        leaf('l1', 'done', { parent: 'g' }),
        leaf('l2', 'active', { parent: 'g' }),
        leaf('l3', 'pending', { parent: 'g' }),
      ],
    }],
    activeTreeId: 't1',
  });
  assert.equal(out.total, 3, '组 g 不进总数，只数三个叶子');
  assert.deepEqual(
    { completed: out.completed, inProgress: out.inProgress, pending: out.pending },
    { completed: 1, inProgress: 1, pending: 1 },
  );
  assert.deepEqual(out.items.map((i) => i.title), ['l1', 'l2', 'l3'], '明细也只列叶子');
});

test('activeTreeId 选中的树优先，认不出时退回第一棵', () => {
  const value = {
    trees: [
      { id: 'old', tasks: [leaf('x', 'done')] },
      { id: 'now', tasks: [leaf('y', 'active')] },
    ],
    activeTreeId: 'now',
  };
  const picked = summarizeTimeline(value);
  assert.equal(picked.activeTreeId, 'now');
  assert.deepEqual(picked.items.map((i) => i.title), ['y']);

  const fallback = summarizeTimeline({ ...value, activeTreeId: 'gone' });
  assert.deepEqual(fallback.items.map((i) => i.title), ['x'], 'activeTreeId 对不上时用第一棵');
});

test('明细带优先级与逐条进度，超长标题截断，最多 8 条', () => {
  const tasks = Array.from({ length: 12 }, (_, i) =>
    leaf(`t${i}`, 'pending', { title: 'x'.repeat(200), priority: i === 0 ? 'P0' : null, done: [i, 12] }));
  const out = summarizeTimeline({ trees: [{ id: 't', tasks }], activeTreeId: 't' });
  assert.equal(out.items.length, 8, '明细封顶 8 条，计数仍报 12');
  assert.equal(out.total, 12);
  assert.equal(out.items[0].priority, 'P0');
  assert.equal(out.items[0].title.length, 121, '120 字 + 省略号');
  assert.deepEqual(out.items[0].done, [0, 12]);
});

test('报告数从 reports 取，树标题带上卡头', () => {
  const out = summarizeTimeline({
    trees: [{ id: 't', title: '接入三界面', tasks: [leaf('a', 'active')] }],
    activeTreeId: 't',
    reports: [{ id: 'r1' }, { id: 'r2' }],
  });
  assert.equal(out.reportCount, 2);
  assert.equal(out.activeTreeTitle, '接入三界面');
  assert.equal(out.treeCount, 1);
});

test('认不出的状态计入总数与 pending，不丢行', () => {
  const out = summarizeTimeline({
    trees: [{ id: 't', tasks: [leaf('a', 'weird-status')] }],
    activeTreeId: 't',
  });
  assert.equal(out.total, 1);
  assert.equal(out.pending, 1);
  assert.equal(out.items.length, 1);
});

test('emptyLive 带空 timeline，老页面拿到完整形状', () => {
  const live = emptyLive('s1');
  assert.equal(live.timeline.enabled, false);
  assert.equal(live.timeline.total, 0);
  assert.deepEqual(live.timeline.items, []);
});
