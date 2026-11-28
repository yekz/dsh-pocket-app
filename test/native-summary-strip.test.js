// 原生总结条取数层的契约测试：折投影与 git 读数都是纯函数，不碰宿主与网络。
import test from 'node:test';
import assert from 'node:assert/strict';
import { foldSummaryStrip } from '../lib/native/summary-strip.mjs';

test('git 读数 → 工作区文件数与增删行、分支名', () => {
  const got = foldSummaryStrip({
    git: { files: 3, additions: 15, deletions: 4, branch: 'feature/strip' },
  });
  assert.deepEqual(got.git, { files: 3, additions: 15, deletions: 4, branch: 'feature/strip' });
  assert.equal(got.workspace, 'feature/strip');
});

test('空 git 读数 → 三项都是 0，分支留空', () => {
  const got = foldSummaryStrip({});
  assert.deepEqual(got.git, { files: 0, additions: 0, deletions: 0, branch: '' });
});

test('投影齐全 → 折出左右两行与进度条读数', () => {
  const live = {
    goal: { title: '架构降熵侦察', roundsStarted: 16, maxRounds: 24 },
    timeline: { completed: 79, total: 84, activeTreeTitle: '落地总结条' },
    agents: {
      total: 71,
      rows: [
        { id: 'a1', label: 'reviewer', activeMs: 34000 },
        { id: 'a2', label: 'checker', activeMs: 66000 },
      ],
    },
  };
  const got = foldSummaryStrip({
    live,
    git: { files: 5, additions: 256, deletions: 177, branch: 'feature/strip' },
  });
  assert.equal(got.workspace, 'feature/strip');
  assert.deepEqual(got.goal, { title: '架构降熵侦察', completed: 16, total: 24 });
  assert.deepEqual(got.timeline, { completed: 79, total: 84, title: '落地总结条' });
  assert.equal(got.agents.total, 71);
  assert.deepEqual(got.agents.rows, [
    { label: 'reviewer', running: true, durationMs: 34000 },
    { label: 'checker', running: true, durationMs: 66000 },
  ]);
  assert.equal(got.progressPercent, 94);
});

test('缺投影 → 字段留空而不是编造数字', () => {
  const got = foldSummaryStrip({ live: {} });
  assert.equal(got.goal, null);
  assert.equal(got.timeline, null);
  assert.equal(got.progressPercent, 0);
});
