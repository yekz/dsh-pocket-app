// 原生总结条取数层的契约测试：折投影与 git numstat 都是纯函数，不碰宿主与网络。
import test from 'node:test';
import assert from 'node:assert/strict';
import { foldSummaryStrip, parseGitNumstat } from '../lib/native/summary-strip.mjs';

test('git numstat → 文件数与增删行汇总，二进制行只记文件', () => {
  const text = '12\t4\ta.js\n-\t-\tb.png\n3\t0\tc.md\n';
  assert.deepEqual(parseGitNumstat(text), { files: 3, additions: 15, deletions: 4 });
});

test('空 numstat → 三项都是 0', () => {
  assert.deepEqual(parseGitNumstat(''), { files: 0, additions: 0, deletions: 0 });
});

test('投影齐全 → 折出左右两行与进度条读数', () => {
  const live = {
    goal: { title: '架构降熵侦察', roundsStarted: 16, maxRounds: 24 },
    timeline: { completed: 79, total: 84 },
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
    workspace: 'dsh-pocket',
    git: { files: 5, additions: 256, deletions: 177 },
  });
  assert.equal(got.workspace, 'dsh-pocket');
  assert.deepEqual(got.goal, { title: '架构降熵侦察', completed: 16, total: 24 });
  assert.deepEqual(got.timeline, { completed: 79, total: 84 });
  assert.equal(got.agents.total, 71);
  assert.deepEqual(got.agents.rows, [
    { label: 'reviewer', running: true, durationMs: 34000 },
    { label: 'checker', running: true, durationMs: 66000 },
  ]);
  assert.deepEqual(got.git, { files: 5, additions: 256, deletions: 177 });
  assert.equal(got.progressPercent, 94);
});

test('缺投影 → 字段留空而不是编造数字', () => {
  const got = foldSummaryStrip({ live: {}, git: null });
  assert.equal(got.goal, null);
  assert.equal(got.timeline, null);
  assert.deepEqual(got.git, { files: 0, additions: 0, deletions: 0 });
  assert.equal(got.progressPercent, 0);
});
