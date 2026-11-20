// 会话产物：解析与合并的纯函数测试（TDD 先红后绿）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import {
  ARTIFACT_SOURCE,
  ARTIFACTS_MAX,
  eventOf,
  parseDeliverableEvent,
  parseChangesEvent,
  parseChangesSummary,
  buildArtifactList,
  artifactName,
} from '../lib/artifacts.mjs';

function deliverableRecord(seq, turn, files, extra = {}) {
  return {
    type: 'event',
    event: {
      type: 'deliverables/presented',
      seq,
      data: { turn, callId: `c${seq}`, files, ...extra },
    },
  };
}

test('事件常量与上限固定', () => {
  assert.deepEqual(ARTIFACT_SOURCE, { DELIVERED: 'delivered', CHANGED: 'changed' });
  assert.equal(ARTIFACTS_MAX, 50);
});

test('eventOf 从 {type:event,event} 记录取出事件本体，非事件返回 null', () => {
  const rec = deliverableRecord(12, 3, []);
  assert.equal(eventOf(rec), rec.event);
  assert.equal(eventOf({ type: 'header' }), null);
  assert.equal(eventOf(null), null);
});

test('eventOf 兼容直接事件对象', () => {
  const ev = { type: 'deliverables/presented', seq: 1, data: { turn: 1, files: [] } };
  assert.equal(eventOf(ev), ev);
});

test('parseDeliverableEvent 从 event.data 解析交付文件', () => {
  const rec = deliverableRecord(12, 3, [{ path: '/w/a.txt', description: '结果' }]);
  assert.deepEqual(parseDeliverableEvent(rec), {
    seq: 12,
    turn: 3,
    files: [{ path: '/w/a.txt', description: '结果' }],
  });
});

test('parseDeliverableEvent 兼容 data 在记录本体的真实样本', () => {
  // 真实样本：事件本体直接带 type/seq/data，没有 {type:'event'} 外层。
  const rec = {
    type: 'deliverables/presented',
    seq: 7,
    data: { turn: 2, callId: 'c7', files: [{ path: '/w/b.md' }] },
  };
  assert.deepEqual(parseDeliverableEvent(rec), {
    seq: 7,
    turn: 2,
    files: [{ path: '/w/b.md' }],
  });
});

test('parseDeliverableEvent 遇到坏 files 返回 null 不抛', () => {
  assert.equal(parseDeliverableEvent(deliverableRecord(1, 1, 'not-array')), null);
  assert.equal(parseDeliverableEvent(deliverableRecord(1, 1, [{ noPath: true }])), null);
  assert.equal(parseDeliverableEvent(null), null);
});

test('parseDeliverableEvent 对别的事件类型返回 null', () => {
  const rec = { type: 'event', event: { type: 'workspace/changes', seq: 1, data: { turn: 1 } } };
  assert.equal(parseDeliverableEvent(rec), null);
});

test('parseChangesEvent 只认 workspace/changes 并返回 seq 与 turn', () => {
  const rec = { type: 'event', event: { type: 'workspace/changes', seq: 9, data: { turn: 4 } } };
  assert.deepEqual(parseChangesEvent(rec), { seq: 9, turn: 4 });
  assert.equal(parseChangesEvent(deliverableRecord(1, 1, [])), null);
  assert.equal(parseChangesEvent({ type: 'event', event: { type: 'workspace/changes', seq: 2, data: {} } }), null);
});

test('parseChangesSummary 把行数映射成 changed 产物', () => {
  const summary = {
    turn: 4,
    files: [{ path: '/w/a.txt', display: 'a.txt', added: 3, deleted: 1 }],
    total: 1,
    added: 3,
    deleted: 1,
  };
  const out = parseChangesSummary(summary, { seq: 9, turn: 4 });
  assert.deepEqual(out, [
    { path: '/w/a.txt', name: 'a.txt', source: 'changed', added: 3, deleted: 1, seq: 9, turn: 4, sessionId: '', index: 0 },
  ]);
});

test('parseChangesSummary 坏数据返回空数组', () => {
  assert.deepEqual(parseChangesSummary(null, { seq: 1, turn: 1 }), []);
  assert.deepEqual(parseChangesSummary({ files: 'bad' }, { seq: 1, turn: 1 }), []);
});

test('parseChangesSummary 给每个 changed 文件带 sessionId 和文件 index', () => {
  const summary = {
    turn: 4,
    files: [
      { path: '/w/a.txt', display: 'a.txt', added: 3, deleted: 1 },
      { path: '/w/b.txt', display: 'b.txt', added: 1, deleted: 0 },
    ],
  };
  const out = parseChangesSummary(summary, { seq: 9, turn: 4, sessionId: 'sess-77' });
  assert.equal(out.length, 2);
  assert.equal(out[0].sessionId, 'sess-77');
  assert.equal(out[0].index, 0);
  assert.equal(out[1].sessionId, 'sess-77');
  assert.equal(out[1].index, 1);
});

test('parseChangesSummary 用 summary.cwd 把相对路径解析成绝对路径', () => {
  const summary = {
    cwd: '/ws/project',
    turn: 4,
    files: [{ path: 'app/src/a.txt', display: 'app/src/a.txt', added: 1, deleted: 0 }],
  };
  const out = parseChangesSummary(summary, { seq: 9, turn: 4 });
  assert.equal(out[0].path, path.resolve('/ws/project', 'app/src/a.txt'),
    '相对路径要相对会话工作区 cwd 解析，不是插件进程 cwd');
});

test('parseChangesSummary 绝对路径原样保留，无 cwd 时相对路径不解析', () => {
  const summary = {
    cwd: '/ws/project',
    files: [
      { path: '/abs/a.txt', display: 'a' },
      { path: 'rel/b.txt', display: 'b' },
    ],
  };
  const out = parseChangesSummary(summary, { seq: 1, turn: 1 });
  assert.equal(out[0].path, '/abs/a.txt', '绝对路径原样保留');
  assert.equal(out[1].path, path.resolve('/ws/project', 'rel/b.txt'));
  const noCwd = parseChangesSummary({ files: [{ path: 'rel/c.txt' }] }, { seq: 1, turn: 1 });
  assert.equal(noCwd[0].path, 'rel/c.txt', '没有 cwd 时保持原样，交给 buildArtifactList 按进程 cwd 解析');
});

test('buildArtifactList 透传 sessionId 和 index 到 changed 产物', () => {
  const changed = [{
    seq: 9, turn: 4,
    files: [{ path: '/w/a.txt', name: 'a.txt', source: 'changed', added: 1, deleted: 0, seq: 9, turn: 4, sessionId: 'sess-77', index: 0 }],
  }];
  const out = buildArtifactList([], changed);
  assert.equal(out[0].sessionId, 'sess-77');
  assert.equal(out[0].index, 0);
});

test('changed 产物缺 sessionId/index 时不生成 diff 坐标字段', () => {
  const changed = [{
    seq: 9, turn: 4,
    files: [{ path: '/w/a.txt', name: 'a.txt', source: 'changed', added: 1, deleted: 0, seq: 9, turn: 4 }],
  }];
  const out = buildArtifactList([], changed);
  assert.equal(out[0].sessionId, undefined);
  assert.equal(out[0].index, undefined);
});

test('buildArtifactList 交付优先：同路径的 changed 被丢弃', () => {
  const delivered = [{
    seq: 5,
    turn: 2,
    files: [{ path: '/w/a.txt', description: '结果' }],
  }];
  const changed = [
    { seq: 9, turn: 4, files: [{ path: '/w/a.txt', name: 'a.txt', source: 'changed', added: 1, deleted: 0, seq: 9, turn: 4 }] },
  ];
  const out = buildArtifactList(delivered, changed);
  assert.equal(out.length, 1);
  assert.equal(out[0].source, 'delivered');
  assert.equal(out[0].description, '结果');
  assert.equal(out[0].added, undefined);
});

test('buildArtifactList 同一路径多次交付：保留 seq 最新的一条', () => {
  const delivered = [
    { seq: 3, turn: 1, files: [{ path: '/w/report.txt', description: '第一版' }] },
    { seq: 9, turn: 4, files: [{ path: '/w/report.txt', description: '第二版' }] },
  ];
  const out = buildArtifactList(delivered, []);
  assert.equal(out.length, 1);
  assert.equal(out[0].seq, 9, '必须保留最近一次交付，先到先得会留下旧版');
  assert.equal(out[0].description, '第二版');
});

test('buildArtifactList 不同路径都保留且按 seq 降序', () => {
  const delivered = [{
    seq: 3,
    turn: 1,
    files: [{ path: '/w/older.txt' }, { path: '/w/newer.txt' }],
  }];
  const changed = [
    { seq: 20, turn: 5, files: [{ path: '/w/changed.py', name: 'changed.py', source: 'changed', added: 2, deleted: 0, seq: 20, turn: 5 }] },
  ];
  const out = buildArtifactList(delivered, changed);
  assert.deepEqual(out.map((x) => [x.path, x.seq]), [
    [path.resolve('/w/changed.py'), 20],
    [path.resolve('/w/older.txt'), 3],
    [path.resolve('/w/newer.txt'), 3],
  ]);
});

test('buildArtifactList 超过上限截断到 ARTIFACTS_MAX 条', () => {
  const delivered = [];
  for (let i = 0; i < ARTIFACTS_MAX + 10; i++) {
    delivered.push({ seq: i, turn: i, files: [{ path: `/w/f${i}.txt` }] });
  }
  const out = buildArtifactList(delivered, []);
  assert.equal(out.length, ARTIFACTS_MAX);
  assert.equal(out[0].seq, ARTIFACTS_MAX + 9);
});

test('buildArtifactList 路径规范化：相对路径与绝对路径指向同一文件时去重', () => {
  const delivered = [{ seq: 1, turn: 1, files: [{ path: '/w/a.txt' }] }];
  const changed = [{ seq: 2, turn: 1, files: [{ path: '/w/./sub/../a.txt', name: 'a.txt', source: 'changed', added: 1, deleted: 0, seq: 2, turn: 1 }] }];
  const out = buildArtifactList(delivered, changed);
  assert.equal(out.length, 1);
  assert.equal(out[0].source, 'delivered');
});

test('artifactName 同名文件追加序号', () => {
  const used = new Set();
  assert.equal(artifactName({ path: '/a/x.txt', name: 'x.txt' }, used), 'x.txt');
  assert.equal(artifactName({ path: '/b/x.txt', name: 'x.txt' }, used), 'x (2).txt');
  assert.equal(artifactName({ path: '/c/x.txt', name: 'x.txt' }, used), 'x (3).txt');
  assert.deepEqual([...used], ['x.txt', 'x (2).txt', 'x (3).txt']);
});
