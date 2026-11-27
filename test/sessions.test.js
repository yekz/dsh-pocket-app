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
  brandOf,
  buildIndex,
  UNASSIGNED_WORKSPACE_ID,
  SESSIONS_MAX_PER_WORKSPACE,
} from '../lib/sessions.mjs';

const HOUR = 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

/** 只取模型三元组：行里还带品牌徽标，深比较整块会把徽标也钉死。 */
function pick(model) {
  return model === null ? null : { provider: model.provider, model: model.model };
}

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

test('shouldHideSession：归档、子代理、带父会话的藏起来；空会话不在这里判死', () => {
  const archived = new Set(['session-archived']);
  assert.equal(shouldHideSession(session('session-archived'), archived), true, '归档会话必须藏');
  assert.equal(shouldHideSession(session('s1', { origin: 'subagent' }), archived), true, '子代理会话必须藏');
  assert.equal(shouldHideSession(session('s2', { parentSessionId: 'session-parent' }), archived), true, '带父会话的必须藏');
  // 空会话只在「它就是当前那条」时可见，而当前会话是客户端本地状态，插件判不了：
  // 所以不管它多久以前开的，这里都放行，由壳按自己的当前会话过滤。
  assert.equal(
    shouldHideSession(session('s3', { blank: true, updatedAt: NOW - 25 * HOUR }), archived),
    false,
    '空会话不能按时间在这里藏（会误伤正在打开的那条）',
  );
  assert.equal(shouldHideSession(session('s5'), archived), false);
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

test('buildIndex：空白会话如实下发 blank，由壳按「是不是当前这条」决定画不画', () => {
  // 宿主语义（dsh-client-ui-workspace 的 sessionVisible）：blank 会话只在 id === current 时可见。
  // 当前会话是每个客户端各自的本地状态，插件不知道，所以这里只上报 blank，不能替壳判死。
  const index = buildIndex({
    now: NOW,
    summaries: [
      session('real', { cwd: '/w', updatedAt: NOW - 60 * 1000 }),
      session('blank-recent', { cwd: '/w', blank: true, updatedAt: NOW - HOUR }),
    ],
    workspaces: [{ id: 'w', title: 'W', path: '/w', status: 'ok' }],
    archivedIds: [],
    pinnedIds: [],
  });

  const rows = index.workspaces[0].sessions;
  assert.deepEqual(rows.map((s) => s.id).sort(), ['blank-recent', 'real']);
  assert.equal(rows.find((s) => s.id === 'blank-recent').blank, true, '空白会话要带 blank，壳才知道它只在当前时显示');
  assert.equal(rows.find((s) => s.id === 'real').blank, false);
});

test('buildIndex：modelSelection 投影变成会话行的 model（provider + model）', () => {
  const index = buildIndex({
    now: NOW,
    summaries: [
      session('s1', {
        cwd: '/w',
        running: true,
        projections: {
          kind: 'cached',
          asOfSeq: 4,
          values: {
            title: '性能审计',
            // 宿主的 wire view：next 是待生效的选择，没有就是 lastUsed。
            modelSelection: { lastUsed: { provider: 'workbuddy', model: 'hy4free' }, next: { provider: 'loomy', model: 'spark-x2.6' } },
          },
        },
      }),
      session('s2', {
        cwd: '/w',
        projections: { kind: 'cached', asOfSeq: 2, values: { modelSelection: { lastUsed: { provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash' }, next: null } } },
      }),
      session('s3', { cwd: '/w' }),
    ],
    workspaces: [{ id: 'w', title: 'W', path: '/w', status: 'ok' }],
    archivedIds: [],
    pinnedIds: [],
  });

  const byId = Object.fromEntries(index.workspaces[0].sessions.map((s) => [s.id, s]));
  assert.deepEqual(pick(byId.s1.model), { provider: 'loomy', model: 'spark-x2.6' }, 'next 优先于 lastUsed');
  assert.deepEqual(pick(byId.s2.model), { provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash' }, 'next 为空时回落到 lastUsed');
  assert.equal(byId.s3.model, null, '没有模型投影就是 null，壳据此不画那一行');
  assert.equal(byId.s1.model.brand, 'spark', 'spark-x2.6 认得出讯飞星火');
  assert.equal(byId.s1.model.mark, 'S');
  assert.equal(byId.s2.model.brand, 'deepseek', 'deepseek-v4.1-flash 认得出品牌');
});

test('brandOf：按模型名认品牌，认不出就用 provider 首字母兜底', () => {
  assert.equal(brandOf('deepseek-v4.1-flash', 'dsh-opencode-go').brand, 'deepseek');
  assert.equal(brandOf('hy4free', 'workbuddy').brand, 'tencent', 'hy4free 是混元');
  assert.equal(brandOf('glm-5.3', 'workbuddy').brand, 'zai');
  assert.equal(brandOf('kimi-k3.1-pro', 'workbuddy').brand, 'kimi');
  assert.equal(brandOf('qwen3.8-max', 'qoder').brand, 'qwen');
  assert.equal(brandOf('gpt-6-luna', 'workbuddy').brand, 'openai');
  assert.equal(brandOf('claude-sonnet-4', 'x').brand, 'claude');
  // 认不出的模型名：按 provider 关键字，再不行就 provider 首字母 + 中性色。
  assert.equal(brandOf('zzz-9', 'unknown-vendor').mark, 'U', '认不出的模型名按 provider 首字母兜底');
  assert.equal(brandOf('', 'workbuddy').mark, 'W');
  assert.equal(brandOf(undefined, undefined).mark, '?');
  // 每个品牌都要有可画的东西：一个字 + 一个颜色。
  for (const [model, provider] of [['deepseek-v4-pro', 'a'], ['mimo-v2.5', 'b'], ['grok-4.7', 'c']]) {
    const b = brandOf(model, provider);
    assert.match(b.mark, /^\S$/, `${model} 的徽标必须是一个字`);
    assert.match(b.color, /^#[0-9a-f]{6}$/i, `${model} 的品牌色必须是十六进制`);
  }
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

test('buildIndex：sessionListMetadata.lastPromptAt 透成 promptAt，供壳判断「跑完了没看过」', () => {
  // 宿主没有已读态：会话列表里没有 lastReadAt / seenAt。
  // 唯一可用的基准是「最后一次人工提问的时间」——更新比它更晚，就是跑完没人看。
  const promptedAt = NOW - 30 * 60 * 1000;
  const index = buildIndex({
    now: NOW,
    summaries: [
      session('s1', {
        cwd: '/w',
        projections: {
          kind: 'cached',
          asOfSeq: 1,
          values: { sessionListMetadata: { blank: false, lastPromptAt: promptedAt } },
        },
      }),
    ],
    workspaces: [{ id: 'w', title: 'W', path: '/w', status: 'ok' }],
    archivedIds: [],
    pinnedIds: [],
  });

  assert.equal(index.workspaces[0].sessions[0].promptAt, promptedAt);
});

test('buildIndex：plan 投影的 active 透成 planActive，未激活或缺投影都是 false', () => {
  const index = buildIndex({
    now: NOW,
    summaries: [
      session('s1', {
        cwd: '/w',
        projections: { kind: 'cached', asOfSeq: 1, values: { plan: { active: true, pending: false } } },
      }),
      session('s2', {
        cwd: '/w',
        projections: { kind: 'cached', asOfSeq: 1, values: { plan: { active: false, pending: true } } },
      }),
      session('s3', { cwd: '/w' }),
    ],
    workspaces: [{ id: 'w', title: 'W', path: '/w', status: 'ok' }],
    archivedIds: [],
    pinnedIds: [],
  });
  const rows = index.workspaces[0].sessions;
  assert.equal(rows.find((r) => r.id === 's1').planActive, true, '已进入计划模式要透 true');
  assert.equal(rows.find((r) => r.id === 's2').planActive, false, 'pending 只是待生效，不能提前亮图标');
  assert.equal(rows.find((r) => r.id === 's3').planActive, false, '老宿主没有 plan 投影时是 false');
});

test('buildIndex：userQuestions 投影里有待答提问时透成 waiting，正文取第一个问题', () => {
  const index = buildIndex({
    now: NOW,
    summaries: [
      session('s1', {
        cwd: '/w',
        projections: {
          kind: 'cached',
          asOfSeq: 1,
          values: {
            userQuestions: {
              active: [{ callId: 'c1', state: 'open', questions: [{ question: '要继续吗？' }] }],
              settled: [],
            },
          },
        },
      }),
      session('s2', {
        cwd: '/w',
        projections: {
          kind: 'cached',
          asOfSeq: 1,
          values: {
            userQuestions: {
              active: [{ callId: 'c2', state: 'continued', questions: [{ question: '已经答过了' }] }],
              settled: [{ callId: 'c2', answers: [] }],
            },
          },
        },
      }),
    ],
    workspaces: [{ id: 'w', title: 'W', path: '/w', status: 'ok' }],
    archivedIds: [],
    pinnedIds: [],
  });

  const rows = index.workspaces[0].sessions;
  assert.equal(rows.find((s) => s.id === 's1').waiting, '要继续吗？', '还有 open 的提问就要透出正文');
  assert.equal(rows.find((s) => s.id === 's2').waiting, '', 'continued 的不再算待答，别让问号一直亮着');
});

test('buildIndex：有任务清单的会话带 tasks 计数，没有的给 null', () => {
  const index = buildIndex({
    now: NOW,
    summaries: [session('s1'), session('s2')],
    workspaces: [],
    archivedIds: [],
    pinnedIds: [],
    tasks: { s1: { total: 7, completed: 3, inProgress: 1, pending: 3 } },
  });
  const rows = index.workspaces[0].sessions;
  assert.deepEqual(
    rows.find((r) => r.id === 's1').tasks,
    { total: 7, completed: 3, inProgress: 1, pending: 3 },
    '进行中的会话要带整份计数，壳靠 total 定格数',
  );
  assert.equal(rows.find((r) => r.id === 's2').tasks, null, '没有清单就是 null，壳据此不画进度条');
});

test('buildIndex：signals 覆盖 waiting 并带出 error（抽屉问号与失败图标的数据源）', () => {
  const index = buildIndex({
    now: NOW,
    summaries: [session('s1'), session('s2')],
    workspaces: [],
    archivedIds: [],
    pinnedIds: [],
    signals: {
      // 审批/计划评审不进 userQuestions 投影，靠事件流信号补上问号
      s1: { waiting: '有工具要你批准', error: '' },
      // 失败态：turn/end error 记下，供原生画红叉
      s2: { waiting: '', error: 'LLM 连接超时' },
    },
  });
  const rows = index.workspaces[0].sessions;
  assert.equal(rows.find((r) => r.id === 's1').waiting, '有工具要你批准', '事件流信号优先于投影');
  assert.equal(rows.find((r) => r.id === 's2').error, 'LLM 连接超时', '失败摘要透到会话行');
  assert.equal(rows.find((r) => r.id === 's1').error, '', '没失败就是空串');
});

test('buildIndex：没有 signals 时 error 回落空串，waiting 仍读投影（老宿主兼容）', () => {
  const index = buildIndex({
    now: NOW,
    summaries: [session('s1', { projections: { values: { userQuestions: { active: [{ state: 'open', questions: [{ question: '投影里的提问？' }] }] } } } })],
    workspaces: [],
    archivedIds: [],
    pinnedIds: [],
  });
  const row = index.workspaces[0].sessions[0];
  assert.equal(row.waiting, '投影里的提问？', '没事件流信号时仍读投影，老功能不退化');
  assert.equal(row.error, '', '没有 signals 时失败字段也要有，原生判据统一');
});

test('buildIndex：signals 的 kind 透成 waitKind，壳按它选通知渠道', () => {
  const index = buildIndex({
    now: NOW,
    summaries: [session('s1'), session('s2')],
    workspaces: [],
    archivedIds: [],
    pinnedIds: [],
    signals: {
      // 计划评审与审批各自有独立渠道，壳不能一律按「等你回答」发
      s1: { waiting: '计划评审', kind: 'plan', error: '' },
      s2: { waiting: '有工具要你批准', kind: 'approval', error: '' },
    },
  });
  const rows = index.workspaces[0].sessions;
  assert.equal(rows.find((r) => r.id === 's1').waitKind, 'plan', '计划评审带出 plan');
  assert.equal(rows.find((r) => r.id === 's2').waitKind, 'approval', '审批带出 approval');
});

test('buildIndex：没有 signals 或 kind 缺失时 waitKind 是空串', () => {
  const index = buildIndex({
    now: NOW,
    summaries: [session('s1'), session('s2')],
    workspaces: [],
    archivedIds: [],
    pinnedIds: [],
    signals: { s1: { waiting: '老插件只有 waiting' } },
  });
  const rows = index.workspaces[0].sessions;
  assert.equal(rows.find((r) => r.id === 's1').waitKind, '', 'kind 缺失时留空，壳回落到 ask');
  assert.equal(rows.find((r) => r.id === 's2').waitKind, '', '没有信号也是空串');
});
