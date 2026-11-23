// 宿主上下文 → 中枢取数函数的适配层。
// 这层直接对着 dsh 的私有服务（sessionController / workspaceRegistry），
// 所以每个降级分支都要有断言：老宿主不能把抽屉端点打成 500。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { hostSessionsSource } from '../lib/sessions.mjs';

const SESSIONS_SOURCE = readFileSync(fileURLToPath(new URL('../lib/sessions.mjs', import.meta.url)), 'utf8');

test('宿主没有会话服务时返回空列表，不抛错', async () => {
  const src = hostSessionsSource({});
  assert.deepEqual(await src.listSummaries(new AbortController().signal), []);
  assert.deepEqual(src.archivedIds(), []);
  assert.deepEqual(src.pinnedIds(), []);
  assert.deepEqual(await src.listWorkspaces(), []);
});

test('会话列表原样取 items，并把取消信号透传给宿主', async () => {
  const seen = [];
  const src = hostSessionsSource({
    sessionController: {
      list: async (req, signal) => {
        seen.push([req, signal]);
        return { items: [{ sessionId: 'session-1' }, { sessionId: 'session-2' }] };
      },
    },
  });
  const signal = new AbortController().signal;
  const items = await src.listSummaries(signal);
  assert.equal(items.length, 2);
  assert.deepEqual(seen[0][0], {}, '列表请求是空对象（分页游标缺省）');
  assert.equal(seen[0][1], signal, '信号要透传，否则代理关连接时宿主还在扫冷日志');
});

test('宿主返回的形状不对时退化成空列表', async () => {
  const src = hostSessionsSource({ sessionController: { list: async () => null } });
  assert.deepEqual(await src.listSummaries(new AbortController().signal), []);
});

test('工作区：id/标题/路径按注册表顺序，status 只区分 missing-dir', async () => {
  const src = hostSessionsSource({
    workspaceRegistry: {
      list: () => [
        { id: 'w1', title: 'Dash', path: '/p/dash', status: async () => 'ok' },
        { id: 'w2', title: 'Gone', path: '/p/gone', status: async () => 'missing-dir' },
        { id: 'w3', title: 'NoStatus', path: '/p/no', status: async () => 'wat' },
        { id: 'w4', title: 'NoFn', path: '/p/nofn' },
      ],
    },
  });
  const workspaces = await src.listWorkspaces();
  assert.deepEqual(workspaces.map((w) => w.id), ['w1', 'w2', 'w3', 'w4']);
  assert.deepEqual(workspaces.map((w) => w.status), ['ok', 'missing-dir', 'ok', 'ok']);
  assert.equal(workspaces[0].path, '/p/dash');
});

test('归档与置顶集合直接读注册表（只读，不写）', () => {
  const archived = new Set(['s-old']);
  const pinned = new Set(['s-pin']);
  const src = hostSessionsSource({ workspaceRegistry: { archivedSessionIds: archived, pinnedSessionIds: pinned } });
  assert.equal(src.archivedIds(), archived);
  assert.equal(src.pinnedIds(), pinned);
});

// 真实宿主里这两个服务是**按需解析**的：插件 apply 时未必已经挂在 ctx 上，
// 直接把 ctx.sessionController 抓进闭包会永远拿到 undefined（抽屉于是空白）。
// 所以取数时必须走 ctx.get()，并且要兼容老宿主只有属性访问没有 get 的情况。
test('服务按需从 ctx.get() 解析，而不是在 apply 时抓一次', async () => {
  const services = new Map();
  const ctx = { get: (name) => services.get(name) };
  const src = hostSessionsSource(ctx);

  assert.deepEqual(await src.listSummaries(new AbortController().signal), [], '还没挂服务时给空列表');

  services.set('sessionController', { list: async () => ({ items: [{ sessionId: 'session-late' }] }) });
  services.set('workspaceRegistry', {
    list: () => [{ id: 'w1', title: 'dsh-pocket', path: '/tmp/dsh-pocket', status: async () => 'ok' }],
    archivedSessionIds: new Set(['session-old']),
    pinnedSessionIds: new Set(['session-late']),
  });

  const items = await src.listSummaries(new AbortController().signal);
  assert.equal(items[0].sessionId, 'session-late', '服务晚于 apply 挂上时也要能取到');
  assert.equal((await src.listWorkspaces())[0].title, 'dsh-pocket');
  assert.deepEqual([...src.archivedIds()], ['session-old']);
  assert.deepEqual([...src.pinnedIds()], ['session-late']);
});

// 「进行中」一列的分格进度条要按会话读任务清单。todos 投影声明了 summary:false，
// 会话列表里根本没有它，只能对每条候选会话单独取一次完整投影。
test('任务进度只读「进行中」那一列：跑着的、等回答的、跑完没看过的', async () => {
  const observed = [];
  const src = hostSessionsSource({
    sessionQuery: {
      observeSession: async (id) => {
        observed.push(id);
        return { projections: { values: { todos: [{ content: 'a', status: 'completed' }] } } };
      },
    },
  });
  const tasks = await src.listTasks([
    { sessionId: 's-run', updatedAt: 100, running: true },
    { sessionId: 's-idle', updatedAt: 100, running: false },
    { sessionId: 's-blank', updatedAt: 100, running: true, blank: true },
    {
      sessionId: 's-ask',
      updatedAt: 100,
      running: false,
      projections: { values: { userQuestions: { active: [{ state: 'open', questions: [{ question: '选哪个' }] }] } } },
    },
    {
      sessionId: 's-review',
      updatedAt: 200,
      running: false,
      projections: { values: { sessionListMetadata: { lastPromptAt: 100 } } },
    },
  ]);
  assert.deepEqual(observed.sort(), ['s-ask', 's-review', 's-run'], '空闲的与空会话不该被观察');
  assert.deepEqual(tasks['s-run'], {
    total: 1, completed: 1, inProgress: 0, pending: 0,
    segments: [{ state: 'completed', progress: 1 }],
  });
  assert.equal(tasks['s-idle'], undefined, '没有候选就没有条目，壳据此不画进度条');
});

test('同一会话的进度按最短间隔重读：一处跑起来不会每 300 毫秒读一次完整投影', async () => {
  let calls = 0;
  let clock = 10_000;
  const src = hostSessionsSource(
    {
      sessionQuery: {
        observeSession: async () => {
          calls += 1;
          return { projections: { values: { todos: [{ content: 'a', status: 'pending' }] } } };
        },
      },
    },
    { now: () => clock },
  );
  await src.listTasks([{ sessionId: 's1', updatedAt: 1000, running: true }]);
  assert.equal(calls, 1);
  clock += 300;
  await src.listTasks([{ sessionId: 's1', updatedAt: 2000, running: true }]);
  assert.equal(calls, 1, '刚读过不到 1.2 秒，状态变了也先复用旧读数，晚一格看不出来');
  clock += 2000;
  await src.listTasks([{ sessionId: 's1', updatedAt: 3000, running: true }]);
  assert.equal(calls, 2, '过了最短间隔才重读');
  clock += 1000;
  await src.listTasks([{ sessionId: 's1', updatedAt: 3000, running: true }]);
  assert.equal(calls, 2, '状态没变就一直复用，不白读');
});

test('观察用完即释放：不释放会把冷会话钉在宿主缓存里', async () => {
  let released = 0;
  const src = hostSessionsSource({
    sessionQuery: {
      observeSession: async () => ({
        projections: { values: { todos: [] } },
        [Symbol.dispose]: () => { released += 1; },
      }),
    },
  });
  await src.listTasks([{ sessionId: 's1', updatedAt: 1, running: true }]);
  assert.equal(released, 1);
});

test('宿主没挂 sessionQuery 时任务进度退化成空对象，抽屉照常出', async () => {
  const src = hostSessionsSource({});
  assert.deepEqual(await src.listTasks([{ sessionId: 's1', updatedAt: 1, running: true }]), {});
});

test('单条会话读失败只丢它自己：一条坏了不能拖垮整列进度', async () => {
  const src = hostSessionsSource({
    sessionQuery: {
      observeSession: async (id) => {
        if (id === 's-bad') throw new Error('boom');
        return { projections: { values: { todos: [{ content: 'a', status: 'completed' }] } } };
      },
    },
  });
  const tasks = await src.listTasks([
    { sessionId: 's-bad', updatedAt: 1, running: true },
    { sessionId: 's-ok', updatedAt: 1, running: true },
  ]);
  assert.equal(tasks['s-bad'], undefined);
  assert.deepEqual(tasks['s-ok'], {
    total: 1, completed: 1, inProgress: 0, pending: 0,
    segments: [{ state: 'completed', progress: 1 }],
  });
});

// ---- Timeline 回退：宿主用 Timeline 代替 todos 时，抽屉进行中区仍要有进度 ----

test('timeline 工具事件要让进度缓存失效：建树与改任务名都刷新徽标', async () => {
  const { isProgressEvent } = await import('../lib/sessions.mjs');
  assert.equal(isProgressEvent({ type: 'timeline/change' }), true, 'timeline 事件改任务树的计数');
  assert.equal(
    isProgressEvent({ type: 'tool/result', data: { name: 'timeline_tree' } }),
    true,
    'timeline_tree 建树不带 task 字样，名字里没 task 也得刷新',
  );
  assert.equal(isProgressEvent({ type: 'tool/result', data: { name: 'timeline_tasks' } }), true);
});

test('任务进度：没有 todos 但有 timeline 时回退到叶子计数，并标出来源', async () => {
  const src = hostSessionsSource({
    sessionQuery: {
      observeSession: async () => ({
        projections: {
          values: {
            todos: [],
            timeline: {
              trees: [{
                id: 't1',
                tasks: [
                  { id: 'g', parent: null, title: '组', status: 'active' },
                  { id: 'a', parent: 'g', title: '叶1', status: 'done' },
                  { id: 'b', parent: 'g', title: '叶2', status: 'active' },
                ],
              }],
              activeTreeId: 't1',
            },
          },
        },
      }),
    },
  });
  const tasks = await src.listTasks([{ sessionId: 's-tl', updatedAt: 1, running: true }]);
  assert.deepEqual(tasks['s-tl'], {
    total: 2, completed: 1, inProgress: 1, pending: 0, source: 'timeline',
    segments: [{ state: 'completed', progress: 1 }, { state: 'inProgress', progress: 0 }],
  }, '组不重复计数；segments 按叶子位置给抽屉画条');
});

test('任务进度：todos 有条目时优先 todos，不被 timeline 顶掉', async () => {
  const src = hostSessionsSource({
    sessionQuery: {
      observeSession: async () => ({
        projections: {
          values: {
            todos: [{ content: 'a', status: 'completed' }],
            timeline: { trees: [{ id: 't', tasks: [{ id: 'x', parent: null, title: 'x', status: 'active' }] }], activeTreeId: 't' },
          },
        },
      }),
    },
  });
  const tasks = await src.listTasks([{ sessionId: 's-both', updatedAt: 1, running: true }]);
  assert.deepEqual(tasks['s-both'], {
    total: 1, completed: 1, inProgress: 0, pending: 0,
    segments: [{ state: 'completed', progress: 1 }],
  });
  assert.equal(tasks['s-both'].source, undefined, 'todos 优先时不带 source');
});

// ---- 子代理明细：抽屉「进行中」行下面那棵树的数据 ----
// 与任务进度同一份投影、同一次租约：两朵信息来自同一次 observeSession，
// 各读一次会让抽屉每 30 秒重建索引时把每条会话翻两遍。

test('子代理明细：只列在跑的，总数含跑完的', async () => {
  const src = hostSessionsSource({
    sessionQuery: {
      observeSession: async () => ({
        projections: {
          values: {
            subagentCatalog: [
              { id: 'c1', label: '画设计稿', createdAt: 1_000 },
              { id: 'c2', createdAt: 2_000 },
              { id: 'c3', label: '已收工', createdAt: 500 },
            ],
          },
        },
      }),
    },
    agents: { get: (id) => ({ id, status: id === 'c3' ? 'idle' : 'running' }) },
  });
  const agents = await src.listAgents([{ sessionId: 's1', updatedAt: 1, running: true }]);
  assert.equal(agents.s1.total, 3);
  assert.equal(agents.s1.working, 2);
  assert.deepEqual(agents.s1.rows.map((r) => r.label), ['画设计稿', 'c2']);
});

test('子代理明细：和任务进度共用同一次观察，不重复开租约', async () => {
  let leases = 0;
  const src = hostSessionsSource({
    sessionQuery: {
      observeSession: async () => {
        leases += 1;
        return {
          projections: { values: { todos: [{ content: 'a', status: 'pending' }], subagentCatalog: [{ id: 'c1' }] } },
        };
      },
    },
    agents: { get: () => ({ status: 'running' }) },
  });
  const rows = [{ sessionId: 's1', updatedAt: 1, running: true }];
  await src.listTasks(rows);
  await src.listAgents(rows);
  assert.equal(leases, 1, '两条读数出自同一次观察');
});

// 抽屉徽标 4/4、底栏「子代理 5/5」——同一个会话两个读数对不上。根因是跑着的会话
// 在 stamp（updatedAt:running:waitingQuestion）没变时一直吃 15 秒缓存，
// 而子代理起来并不改会话的 updatedAt。
test('跑着的会话越过去抖窗口就重读，不吃满缓存窗口', async () => {
  let clock = 10_000;
  let calls = 0;
  const src = hostSessionsSource({
    sessionQuery: {
      observeSession: async () => {
        calls += 1;
        return {
          projections: {
            values: { subagentCatalog: calls === 1 ? [{ id: 'c1' }, { id: 'c2' }] : [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }] },
          },
        };
      },
    },
    agents: { get: () => ({ status: 'running' }) },
  }, { now: () => clock });
  const rows = [{ sessionId: 's1', updatedAt: 1, running: true }];
  assert.equal((await src.listAgents(rows)).s1.total, 2);
  // stamp 一个字没改，只把时间推过去抖窗口：读数必须跟上来。
  clock += 1_300;
  assert.equal((await src.listAgents(rows)).s1.total, 3, '跑着的会话不能停在旧读数');
});

test('没在跑的会话在缓存窗口内复用旧读数，不多开租约', async () => {
  let clock = 10_000;
  let calls = 0;
  const src = hostSessionsSource({
    sessionQuery: {
      observeSession: async () => {
        calls += 1;
        return { projections: { values: { todos: [{ content: 'a', status: 'pending' }] } } };
      },
    },
  }, { now: () => clock });
  const rows = [{ sessionId: 's1', updatedAt: 5_000, running: false, projections: { values: { sessionListMetadata: { lastPromptAt: 1_000 } } } }];
  await src.listTasks(rows);
  clock += 1_300;
  await src.listTasks(rows);
  assert.equal(calls, 1, '状态没变就不重读');
});

test('观察偶发失败时沿用上一次成功读数，行不会塌成空', async () => {
  let clock = 10_000;
  let fail = false;
  const src = hostSessionsSource({
    sessionQuery: {
      observeSession: async () => {
        if (fail) throw new Error('observe boom');
        return { projections: { values: { todos: [{ content: 'a', status: 'completed' }] } } };
      },
    },
  }, { now: () => clock });
  const rows = [{ sessionId: 's1', updatedAt: 1, running: true }];
  assert.equal((await src.listTasks(rows)).s1.completed, 1);
  fail = true;
  clock += 1_300;
  const after = await src.listTasks(rows);
  assert.equal(after.s1.completed, 1, '读失败不该把已知的进度清空');
});

// 子代理会话也会「在跑」，但它永远不上可见行。让它占候选名额，
// 被挤掉的是一条真正要显示的父会话，那条行会连徽标带树一起消失。
test('观察连续失败三次后清掉陈旧进度，不再当当前读数返回', async () => {
  let clock = 10_000;
  let fail = false;
  const src = hostSessionsSource({
    sessionQuery: {
      observeSession: async () => {
        if (fail) throw new Error('observe boom');
        return { projections: { values: { todos: [{ content: 'a', status: 'completed' }] } } };
      },
    },
  }, { now: () => clock });
  const rows = [{ sessionId: 's1', updatedAt: 1, running: true }];
  assert.equal((await src.listTasks(rows)).s1.completed, 1, '首次观察成功');
  fail = true;
  clock += 1_300;
  assert.equal((await src.listTasks(rows)).s1.completed, 1, '第 1 次失败沿用旧读数');
  clock += 1_300;
  assert.equal((await src.listTasks(rows)).s1.completed, 1, '第 2 次失败仍沿用');
  clock += 1_300;
  assert.equal((await src.listTasks(rows)).s1, undefined, '连续 3 次失败后清缓存，不再返回陈旧进度');
});

test('子代理会话不占进度候选名额', async () => {
  const seen = [];
  const src = hostSessionsSource({
    sessionQuery: {
      observeSession: async (id) => {
        seen.push(id);
        return { projections: { values: {} } };
      },
    },
  });
  await src.listTasks([
    { sessionId: 'child', running: true, origin: 'subagent' },
    { sessionId: 'nested', running: true, parentSessionId: 'main' },
    { sessionId: 'main', running: true },
  ]);
  assert.deepEqual(seen, ['main']);
});

test('子代理明细：宿主没挂 sessionQuery 时退化成空对象', async () => {
  const src = hostSessionsSource({});
  assert.deepEqual(await src.listAgents([{ sessionId: 's1', updatedAt: 1, running: true }]), {});
});

test('慢轮 24 条候选各取一次时钟：轮首 at 高估不会把刚读过的会话误判成过期', async () => {
  let clock = 10_000;
  let leases = 0;
  const src = hostSessionsSource({
    sessionQuery: {
      observeSession: async () => {
        leases += 1;
        clock += 800; // 模拟每条观察耗时 800ms：24 条串行 ≈ 19.2s
        return { projections: { values: { todos: [{ content: 'a', status: 'pending' }] } } };
      },
    },
  }, { now: () => clock });
  // updatedAt 递增 → 进度候选按降序读，s0 最后一条观察（此刻 ≈ 10_000 + 23×800）。
  const rows = Array.from({ length: 24 }, (_, i) => ({ sessionId: `s${i}`, updatedAt: 1_000 + i, running: true }));
  await src.listTasks(rows);
  assert.equal(leases, 24, '第一轮每条会话观察一次');
  // 紧接着只读第一条观察（s0）：轮首 at 把它记成 19.2 秒前读的，误判过期再读一遍；
  // 逐条取 at 则记成 800ms 前，复用缓存。
  await src.listAgents([rows[0]]); // s0 是第一轮最后观察的一条
  assert.equal(leases, 24, '轮首 at 会把最后观察的一条误判成过期；逐条取 at 则复用缓存');
});

test('createSessionsHub 不保留只写不读的 latest 死缓存', () => {
  const body = SESSIONS_SOURCE.slice(SESSIONS_SOURCE.indexOf('export function createSessionsHub'));
  assert.equal(/\blatest\b/.test(body), false, 'build() 应直接返回 buildIndex 结果，不再写从未读取的 latest 变量');
});
