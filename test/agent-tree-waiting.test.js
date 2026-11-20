// g3 子代理树「等你回答」行：lib 侧把子会话摘要里的 waitingQuestion 注进父会话的子代理明细。
// 数据源是子会话摘要的 userQuestions 投影，不是 notify 信号——notify 刻意跳过子会话会话。
// 这样「跑完的不上树」口径不变：只给确实在树上、且正在等回答的 child 补一个 waiting 字段。

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildIndex } from '../lib/sessions.mjs';

const NOW = 1_800_000_000_000;

function session(id, extra = {}) {
  return { sessionId: id, updatedAt: NOW, running: false, blank: false, agentAvailable: true, ...extra };
}

function withWaiting(question) {
  return {
    projections: {
      kind: 'cached',
      asOfSeq: 1,
      values: question
        ? { userQuestions: { active: [{ state: 'open', questions: [{ question }] }], settled: [] } }
        : {},
    },
  };
}

function agentsFor(parentId, rows) {
  return { [parentId]: { total: rows.length, working: rows.length, rows } };
}

test('buildIndex：子会话摘要露出 waitingQuestion 时，父会话子代理行带 waiting', () => {
  const index = buildIndex({
    now: NOW,
    summaries: [
      session('p1', { cwd: '/w', running: true }),
      session('c1', { ...withWaiting('该选哪个方案？'), cwd: '/w', origin: 'subagent', parentSessionId: 'p1' }),
      session('c2', { cwd: '/w', origin: 'subagent', parentSessionId: 'p1' }),
    ],
    workspaces: [{ id: 'w', title: 'W', path: '/w', status: 'ok' }],
    agents: agentsFor('p1', [
      { id: 'c1', label: '调研', startAt: 1 },
      { id: 'c2', label: '复核', startAt: 2 },
    ]),
  });
  const row = index.workspaces[0].sessions.find((s) => s.id === 'p1');
  assert.equal(row.agents.rows.find((r) => r.id === 'c1').waiting, '该选哪个方案？');
  assert.equal(row.agents.rows.find((r) => r.id === 'c2').waiting, '');
});

test('buildIndex：没有摘要投影的子代理行不凭空多出 waiting', () => {
  const index = buildIndex({
    now: NOW,
    summaries: [session('p1', { cwd: '/w', running: true })],
    workspaces: [{ id: 'w', title: 'W', path: '/w', status: 'ok' }],
    agents: agentsFor('p1', [{ id: 'x', label: 'x', startAt: 1 }]),
  });
  const row = index.workspaces[0].sessions.find((s) => s.id === 'p1');
  assert.equal(row.agents.rows[0].waiting, '');
});

test('buildIndex：没有子代理明细的会话整块保持 null', () => {
  const index = buildIndex({
    now: NOW,
    summaries: [session('p1', { cwd: '/w' })],
    workspaces: [{ id: 'w', title: 'W', path: '/w', status: 'ok' }],
  });
  assert.equal(index.workspaces[0].sessions[0].agents, null);
});
