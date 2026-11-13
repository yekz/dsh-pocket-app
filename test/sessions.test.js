// 工作区抽屉的数据索引（lib/sessions.mjs）：把宿主的两份真相合成一份壳能直接渲染的列表。
// 这两份真相是「会话列表」（sessionController.list，只有 cwd/时间/运行态，没有标题）
// 和「工作区注册表」（workspaceRegistry，标题、顺序、归档集合）。
// 过滤已归档是这里的唯一权威：壳不重复判断，避免两处规则漂移。

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  displayTitleOf,
  workspaceTitleOf,
  shouldHideSession,
  buildIndex,
  UNASSIGNED_WORKSPACE_ID,
  SESSIONS_MAX_PER_WORKSPACE,
} from '../lib/sessions.mjs';

const HOUR = 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

function session(id, extra = {}) {
  return {
    sessionId: id,
    updatedAt: NOW - HOUR,
    running: false,
    blank: false,
    agentAvailable: true,
    ...extra,
  };
}

test('displayTitleOf：有标题用标题，没标题用目录名，再没有用 id', () => {
  assert.equal(displayTitleOf('性能审计', '/Users/kezhong/projects/dsh-pocket', 'session-x'), '性能审计');
  assert.equal(displayTitleOf(undefined, '/Users/kezhong/projects/dsh-pocket', 'session-x'), 'dsh-pocket');
  assert.equal(displayTitleOf(undefined, undefined, 'session-x'), 'session-x');
  assert.equal(displayTitleOf('   ', '/a/b', 'session-x'), 'b', '空白标题要当没有');
});

test('workspaceTitleOf：去掉尾部斜杠，根目录回落原值', () => {
  assert.equal(workspaceTitleOf('/Users/kezhong/projects/dsh-pocket/'), 'dsh-pocket');
  assert.equal(workspaceTitleOf('/a/b'), 'b');
  assert.equal(workspaceTitleOf('/'), '/');
});

test('shouldHideSession：归档、子代理、24 小时前的空会话都要藏起来', () => {
  const archived = new Set(['session-archived']);
  assert.equal(shouldHideSession(session('session-archived'), archived, NOW), true, '归档会话必须藏');
  assert.equal(shouldHideSession(session('s1', { origin: 'subagent' }), archived, NOW), true, '子代理会话必须藏');
  assert.equal(shouldHideSession(session('s2', { parentSessionId: 'session-parent' }), archived, NOW), true, '带父会话的必须藏');
  assert.equal(
    shouldHideSession(session('s3', { blank: true, updatedAt: NOW - 25 * HOUR }), archived, NOW),
    true,
    '超过 24 小时的空会话必须藏',
  );
  assert.equal(
    shouldHideSession(session('s4', { blank: true, updatedAt: NOW - 2 * HOUR }), archived, NOW),
    false,
    '刚打开的空会话要留着（用户可能正要发消息）',
  );
  assert.equal(shouldHideSession(session('s5'), archived, NOW), false);
});

test('buildIndex：按工作区归组，未登记的 cwd 落到「未分组」', () => {
  const index = buildIndex({
    now: NOW,
    summaries: [
      session('s1', { cwd: '/work/alpha' }),
      session('s2', { cwd: '/work/beta' }),
      session('s3', { cwd: '/work/unknown' }),
      session('s4', { cwd: undefined }),
    ],
    workspaces: [
      { id: 'w-alpha', title: 'Alpha', path: '/work/alpha', status: 'ok' },
      { id: 'w-beta', title: 'Beta', path: '/work/beta', status: 'missing-dir' },
      { id: 'w-empty', title: 'Empty', path: '/work/empty', status: 'ok' },
    ],
    archivedIds: [],
    pinnedIds: [],
  });

  assert.deepEqual(
    index.workspaces.map((w) => w.id),
    ['w-alpha', 'w-beta', 'w-empty', UNASSIGNED_WORKSPACE_ID],
    '工作区顺序跟注册表，未分组永远垫底',
  );
  assert.deepEqual(index.workspaces[0].sessions.map((s) => s.id), ['s1']);
  assert.deepEqual(index.workspaces[1].sessions.map((s) => s.id), ['s2']);
  assert.deepEqual(index.workspaces[2].sessions, [], '空工作区也返回，避免新建会话时列表突然冒出一组');
  assert.equal(index.workspaces[1].status, 'missing-dir', '目录消失要如实上报');
  assert.deepEqual(index.workspaces[3].sessions.map((s) => s.id).sort(), ['s3', 's4']);
  assert.equal(index.generatedAt, NOW);
  assert.equal(index.truncated, false);
});

test('buildIndex：置顶在前，其余按更新时间降序', () => {
  const index = buildIndex({
    now: NOW,
    summaries: [
      session('old', { cwd: '/w', updatedAt: NOW - 10 * HOUR }),
      session('new', { cwd: '/w', updatedAt: NOW - 1 * HOUR }),
      session('pinned', { cwd: '/w', updatedAt: NOW - 50 * HOUR }),
    ],
    workspaces: [{ id: 'w', title: 'W', path: '/w', status: 'ok' }],
    archivedIds: [],
    pinnedIds: ['pinned'],
  });

  assert.deepEqual(index.workspaces[0].sessions.map((s) => s.id), ['pinned', 'new', 'old']);
  assert.equal(index.workspaces[0].sessions[0].pinned, true);
  assert.equal(index.workspaces[0].sessions[1].pinned, false);
});

test('buildIndex：标题取 projection，带 running/agentAvailable 供抽屉显示', () => {
  const index = buildIndex({
    now: NOW,
    summaries: [
      session('s1', {
        cwd: '/w',
        running: true,
        agentAvailable: true,
        projections: { kind: 'cached', asOfSeq: 3, values: { title: '性能审计' } },
      }),
    ],
    workspaces: [{ id: 'w', title: 'W', path: '/w', status: 'ok' }],
    archivedIds: [],
    pinnedIds: [],
  });

  const row = index.workspaces[0].sessions[0];
  assert.equal(row.title, '性能审计');
  assert.equal(row.displayTitle, '性能审计');
  assert.equal(row.running, true);
  assert.equal(row.agentAvailable, true);
});

test('buildIndex：归档会话一个都不出现，且不计入 truncated', () => {
  const index = buildIndex({
    now: NOW,
    summaries: [
      session('keep', { cwd: '/w' }),
      session('gone', { cwd: '/w' }),
    ],
    workspaces: [{ id: 'w', title: 'W', path: '/w', status: 'ok' }],
    archivedIds: ['gone'],
    pinnedIds: ['gone'],
  });

  assert.deepEqual(index.workspaces[0].sessions.map((s) => s.id), ['keep']);
});

test('buildIndex：单工作区超过上限时截断并标记', () => {
  const many = Array.from({ length: SESSIONS_MAX_PER_WORKSPACE + 5 }, (_, i) =>
    session(`s${i}`, { cwd: '/w', updatedAt: NOW - i * 1000 }),
  );

  const index = buildIndex({
    now: NOW,
    summaries: many,
    workspaces: [{ id: 'w', title: 'W', path: '/w', status: 'ok' }],
    archivedIds: [],
    pinnedIds: [],
  });

  assert.equal(index.workspaces[0].sessions.length, SESSIONS_MAX_PER_WORKSPACE);
  assert.equal(index.truncated, true, '被截断要如实上报，壳才能提示');
  assert.equal(index.workspaces[0].sessions[0].id, 's0', '留下的是最新的');
});

test('buildIndex：没有 cwd 的会话也保留在未分组里', () => {
  const index = buildIndex({
    now: NOW,
    summaries: [session('s1', { cwd: undefined })],
    workspaces: [],
    archivedIds: [],
    pinnedIds: [],
  });

  assert.equal(index.workspaces.length, 1);
  assert.equal(index.workspaces[0].id, UNASSIGNED_WORKSPACE_ID);
  assert.equal(index.workspaces[0].title, '未分组');
  assert.deepEqual(index.workspaces[0].sessions.map((s) => s.id), ['s1']);
});
