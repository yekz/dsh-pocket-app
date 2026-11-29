// Timeline 工具的 session 投影 → 三界面共用的叶子任务计数与明细。
// 口径：只数叶子、组由叶子派生不重复计；retired 不进总数；状态名照抄宿主，
// 不把 active 悄悄翻成 in_progress（那会让底栏与浮窗各报一套）。

import test from 'node:test';
import assert from 'node:assert/strict';

import { emptyLive, summarizeTimeline, timelineSegments, summarizeReports, todoSegments, summarizeTrees } from '../lib/live.mjs';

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

test('明细全量列出：有多少条列多少条，只截标题不吞条目', () => {
  const tasks = Array.from({ length: 12 }, (_, i) =>
    leaf(`t${i}`, 'pending', { title: 'x'.repeat(200), priority: i === 0 ? 'P0' : null, done: [i, 12] }));
  const out = summarizeTimeline({ trees: [{ id: 't', tasks }], activeTreeId: 't' });
  assert.equal(out.items.length, 12, '12 条全列，不截断');
  assert.equal(out.total, 12);
  assert.equal(out.items[0].priority, 'P0');
  assert.equal(out.items[0].title.length, 121, '只截超长标题到 120 字 + 省略号');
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

// ---- 分段进度：一格对应一条任务，按各自位置与自身百分比填 ----

test('时间线段位：一条任务一格，完成/进行/待办按各自位置，不按「前 N 格」', () => {
  const segs = timelineSegments({
    trees: [{
      id: 't',
      tasks: [
        leaf('a', 'pending'),
        leaf('b', 'done'),
        leaf('c', 'active', { done: [2, 5] }),
        leaf('d', 'blocked'),
        leaf('e', 'done'),
      ],
    }],
    activeTreeId: 't',
  });
  assert.deepEqual(segs, [
    { state: 'pending', progress: 0 },
    { state: 'completed', progress: 1 },
    { state: 'inProgress', progress: 0.4 },
    { state: 'blocked', progress: 0 },
    { state: 'completed', progress: 1 },
  ], '第 2 条完成就第 2 格绿，不是前两格绿；第 3 条 2/5 就是 40% 填充');
});

test('时间线段位：组不占格，retired 不占格', () => {
  const segs = timelineSegments({
    trees: [{
      id: 't',
      tasks: [
        leaf('g', 'active'),
        leaf('l1', 'done', { parent: 'g' }),
        leaf('l2', 'retired', { parent: 'g' }),
        leaf('l3', 'pending', { parent: 'g' }),
      ],
    }],
    activeTreeId: 't',
  });
  assert.deepEqual(segs, [
    { state: 'completed', progress: 1 },
    { state: 'pending', progress: 0 },
  ]);
});

test('时间线段位：子任务晚于同级创建时按树序对位，不按投影顺序', () => {
  const value = {
    trees: [{
      id: 't',
      tasks: [
        leaf('a', 'done'),
        leaf('b', 'done'),
        leaf('g', 'active'),
        leaf('c', 'pending'),
        leaf('d', 'pending'),
        leaf('e', 'done'),
        leaf('f', 'done'),
        leaf('g1', 'active', { parent: 'g' }),
        leaf('g2', 'pending', { parent: 'g' }),
      ],
    }],
    activeTreeId: 't',
  };
  const expected = [
    { state: 'completed', progress: 1 },
    { state: 'completed', progress: 1 },
    { state: 'inProgress', progress: 0 },
    { state: 'pending', progress: 0 },
    { state: 'pending', progress: 0 },
    { state: 'pending', progress: 0 },
    { state: 'completed', progress: 1 },
    { state: 'completed', progress: 1 },
  ];
  assert.deepEqual(timelineSegments(value), expected, '段位按深度优先树序，与列表行顺序一一对应');
  const out = summarizeTimeline(value);
  assert.deepEqual(out.segments, expected, 'summarizeTimeline 的段位与 live 端点同源同序');
  assert.deepEqual(out.items.map((i) => i.title), ['a', 'b', 'g1', 'g2', 'c', 'd', 'e', 'f'], '叶子明细与段位同序');
});

test('时间线段位：多层组的叶子插在投影末尾仍紧跟组的展示位置', () => {
  const value = {
    trees: [{
      id: 't',
      tasks: [
        leaf('g1', 'active', { title: '父组' }),
        leaf('g2', 'active', { parent: 'g1', title: '子组' }),
        leaf('s', 'pending', { title: '同级叶子' }),
        leaf('deep', 'done', { parent: 'g2', title: '深层叶子', done: [1, 1] }),
      ],
    }],
    activeTreeId: 't',
  };
  assert.deepEqual(timelineSegments(value), [
    { state: 'completed', progress: 1 },
    { state: 'pending', progress: 0 },
  ], '深层叶子按树序排第一格，同级叶子排第二格');
});

test('todos 段位：一条一格，status 映射到状态，无百分比', () => {
  assert.deepEqual(
    todoSegments([
      { content: 'a', status: 'pending' },
      { content: 'b', status: 'in_progress' },
      { content: 'c', status: 'completed' },
    ]),
    [
      { state: 'pending', progress: 0 },
      { state: 'inProgress', progress: 1 },
      { state: 'completed', progress: 1 },
    ],
  );
  assert.deepEqual(todoSegments(undefined), [], '没有 todos 时给空段位');
});

test('段位全量：70 条给 70 格，不截断', () => {
  const tasks = Array.from({ length: 70 }, (_, i) => leaf(`t${i}`, 'pending'));
  const segs = timelineSegments({ trees: [{ id: 't', tasks }], activeTreeId: 't' });
  assert.equal(segs.length, 70);
});

// ---- 明细带详情 ----

// ---- 多组任务树：全量列出，活动树仍由 activeTreeId 定 ----

test('树列表：全量列出每棵树的 id/title/叶子计数，活动树排第一', () => {
  const value = {
    trees: [
      { id: 't1', title: '第一组', tasks: [leaf('a', 'done'), leaf('b', 'active')] },
      { id: 't2', title: '第二组', tasks: [leaf('c', 'pending'), leaf('d', 'pending'), leaf('e', 'done')] },
      { id: 't3', title: '第三组', tasks: [leaf('g', 'active'), leaf('l', 'done', { parent: 'g' })] },
    ],
    activeTreeId: 't2',
  };
  const trees = summarizeTrees(value);
  assert.equal(trees.length, 3, '5 组列 5 组，不截断');
  assert.deepEqual(
    { id: trees[0].activeTreeId, title: trees[0].activeTreeTitle, total: trees[0].total, completed: trees[0].completed, inProgress: trees[0].inProgress, active: trees[0].active },
    { id: 't2', title: '第二组', total: 3, completed: 1, inProgress: 0, active: true },
  );
  assert.equal(trees[1].activeTreeId, 't1', '第二项是第一组，活动树排前');
  assert.equal(trees[1].active, false);
  assert.equal(trees[2].total, 1, '第三组的组 g 不重复计数，只算叶子 l');
  assert.equal(trees[0].items.length, 3, '每棵树带自己的明细，切树不必再取数');
});

test('树列表：activeTreeId 认不出时第一棵当活动树', () => {
  const trees = summarizeTrees({
    trees: [{ id: 'a', title: 'A', tasks: [] }, { id: 'b', title: 'B', tasks: [] }],
    activeTreeId: 'gone',
  });
  assert.equal(trees[0].activeTreeId, 'a');
  assert.equal(trees[0].active, true);
  assert.equal(trees[1].active, false);
});

test('树列表：坏形状给空，不抛错', () => {
  for (const bad of [undefined, null, 'x', 7, {}, { trees: 'x' }]) {
    assert.deepEqual(summarizeTrees(bad), []);
  }
});

test('summarizeTimeline 带 trees 列表，活动树仍是当前明细', () => {
  const out = summarizeTimeline({
    trees: [
      { id: 'a', title: 'A', tasks: [leaf('x', 'done')] },
      { id: 'b', title: 'B', tasks: [leaf('y', 'active')] },
    ],
    activeTreeId: 'b',
  });
  assert.equal(out.trees.length, 2);
  assert.deepEqual(out.items.map((i) => i.title), ['y'], '明细仍是活动树 B');
  assert.equal(out.treeCount, 2);
});

test('明细带 note 与 details，超长截断', () => {
  const out = summarizeTimeline({
    trees: [{
      id: 't',
      tasks: [leaf('a', 'active', { note: '短注', details: '长文'.repeat(300) })],
    }],
    activeTreeId: 't',
  });
  assert.equal(out.items[0].note, '短注');
  assert.equal(out.items[0].details.length, 600, '详情全量下发，不在数据层截断');
});

// ---- 报告：三层摘要，取最近几条 ----

test('报告折叠：取最近 N 条，保留层级/时间/来源与三段摘要', () => {
  const reports = [
    { id: 'r1', level: 0, start: 100, end: 200, source: 'model', toolCount: 5,
      summary: { progress: ['做了 A'], uncertainties: ['不确定 B'], userActions: ['用户选了 C'] } },
    { id: 'r2', level: 1, start: 300, end: 400, source: 'no-activity', toolCount: 0,
      summary: { progress: [], uncertainties: [], userActions: [] } },
  ];
  const out = summarizeReports(reports);
  assert.deepEqual(out, [
    {
      id: 'r2', level: 1, start: 300, end: 400, source: 'no-activity', toolCount: 0,
      progress: [], uncertainties: [], userActions: [],
    },
    {
      id: 'r1', level: 0, start: 100, end: 200, source: 'model', toolCount: 5,
      progress: ['做了 A'], uncertainties: ['不确定 B'], userActions: ['用户选了 C'],
    },
  ], '按 end 倒序，新的在前');
});

test('报告全量列出：10 份给 10 份，摘要每段也全列', () => {
  const reports = Array.from({ length: 10 }, (_, i) => ({
    id: `r${i}`, level: 0, start: i * 10, end: i * 10 + 5, source: 'model', toolCount: i,
    summary: { progress: ['a', 'b', 'c', 'd', 'e'], uncertainties: [], userActions: [] },
  }));
  const out = summarizeReports(reports);
  assert.equal(out.length, 10);
  assert.equal(out[0].progress.length, 5, '摘要 5 行全列，不砍到 3 行');
});

test('报告折叠：坏形状与空数组不抛错', () => {
  for (const bad of [undefined, null, 'x', 7, { reports: 'x' }]) {
    assert.deepEqual(summarizeReports(bad), []);
  }
});

// ---- 子任务层级：浮窗要按父子结构画，计数仍只算叶子 ----

test('层级节点：组与子任务都下发，retired 不进节点', () => {
  const out = summarizeTimeline({
    trees: [{
      id: 't',
      title: '清理',
      tasks: [
        leaf('g', 'active', { title: '分流并执行安全清理' }),
        leaf('l1', 'done', { parent: 'g', title: '清理 server' }),
        leaf('l2', 'active', { parent: 'g', title: '清理 client' }),
        leaf('r', 'retired', { parent: 'g', title: '已废弃' }),
      ],
    }],
    activeTreeId: 't',
  });
  assert.deepEqual(out.nodes.map((n) => [n.id, n.parent, n.group]), [
    ['g', '', true],
    ['l1', 'g', false],
    ['l2', 'g', false],
  ], '按投影顺序给全部未 retired 任务，parent 为根时是空串');
  assert.deepEqual(out.items.map((i) => i.title), ['清理 server', '清理 client'], '明细仍只列叶子');
  assert.equal(out.total, 2, '计数仍是叶子口径，组与 retired 不重复');
});

test('组进度按 timeShare 加权派生，状态由子任务收敛', () => {
  const out = summarizeTimeline({
    trees: [{
      id: 't',
      tasks: [
        leaf('g', 'pending', { title: '组', timeShare: 3 }),
        leaf('a', 'done', { parent: 'g', title: '重子任务', timeShare: 3, done: [1, 1] }),
        leaf('b', 'active', { parent: 'g', title: '轻子任务', timeShare: 1, done: [0, 1] }),
      ],
    }],
    activeTreeId: 't',
  });
  const group = out.nodes.find((n) => n.id === 'g');
  assert.equal(group.status, 'active', '子任务在跑，组就是进行中，不读组自身旧状态');
  assert.equal(group.progress, 0.75, '权重 3 完成 + 权重 1 在跑，组进度 75%');
  assert.deepEqual(group.done, [75, 100], '行尾百分比读同一份派生进度');
  assert.equal(group.priority, '');
});

test('多层子任务：逐层派生，叶子保留原始 done', () => {
  const out = summarizeTimeline({
    trees: [{
      id: 't',
      tasks: [
        leaf('root', 'pending', { timeShare: 1 }),
        leaf('mid', 'pending', { parent: 'root', timeShare: 1 }),
        leaf('leaf', 'done', { parent: 'mid', title: '最深层', priority: 'P0', done: [1, 1], note: '注' }),
      ],
    }],
    activeTreeId: 't',
  });
  assert.deepEqual(out.nodes.map((n) => [n.id, n.parent, n.group, n.progress]), [
    ['root', '', true, 1],
    ['mid', 'root', true, 1],
    ['leaf', 'mid', false, 1],
  ], '祖先与中间组都从叶子派生；叶子 done 原样保留');
  assert.equal(out.nodes[2].priority, 'P0');
  assert.equal(out.nodes[2].note, '注');
});

test('没有时间线或形状不对时 nodes 为空', () => {
  assert.deepEqual(emptyLive('s1').timeline.nodes, []);
  for (const bad of [undefined, null, 'x', 7, {}, { trees: 'x' }]) {
    assert.deepEqual(summarizeTimeline(bad).nodes, []);
  }
});

test('切树时每棵树带自己的层级节点', () => {
  const trees = summarizeTrees({
    trees: [
      { id: 'a', title: 'A', tasks: [leaf('g', 'active'), leaf('l', 'done', { parent: 'g' })] },
      { id: 'b', title: 'B', tasks: [leaf('x', 'pending')] },
    ],
    activeTreeId: 'a',
  });
  assert.deepEqual(trees[0].nodes.map((n) => n.id), ['g', 'l']);
  assert.deepEqual(trees[1].nodes.map((n) => n.id), ['x']);
});
