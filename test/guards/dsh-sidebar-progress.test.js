// 守卫：侧栏行内「任务进度 + 子代理树」的取数与简化逻辑
// 被测对象是 backup/dsh-core/repack/sidebar-progress.js —— 它同时被注入 DSH 的 client bundle。
// 口径：每一行都展开，没有任务与子代理就计数显 0。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  dspBrandKey,
  dspDurText,
  dspElapsedMs,
  dspProgressOf,
  dspShortModel,
} from '../../backup/dsh-core/repack/sidebar-progress.js';

/** 构造一份列表快照：projectionsBySession 挂投影值，byId 挂子会话摘要 */
function listOf(sessions) {
  const projectionsBySession = {};
  const byId = {};
  for (const id of Object.keys(sessions)) {
    projectionsBySession[id] = { values: sessions[id].values };
    byId[id] = sessions[id].summary;
  }
  return { projectionsBySession, byId };
}

test('待办清单优先作为任务来源，完成与进行中分别计数', () => {
  const list = listOf({
    s1: {
      values: {
        todos: [
          { content: '定位侧栏源码', status: 'completed' },
          { content: '写补丁', status: 'in_progress' },
          { content: '重打包验证', status: 'pending' },
        ],
      },
    },
  });

  const progress = dspProgressOf({ id: 's1', running: true }, list, new Map(), () => undefined);

  assert.equal(progress.total, 3, '总格数等于待办条数');
  assert.equal(progress.done, 1, '完成格数等于 completed 待办数');
  assert.equal(progress.active, 1, '进行中格数等于 in_progress 待办数');
});

test('没有待办才退回团队任务，两者不重复计数', () => {
  const list = listOf({
    s1: {
      values: {
        todos: [],
        agentTeam: {
          enabled: true,
          tasks: [
            { id: 't1', status: 'completed' },
            { id: 't2', status: 'in_progress' },
            { id: 't3', status: 'deleted' },
          ],
        },
      },
    },
  });

  const progress = dspProgressOf({ id: 's1', running: true }, list, new Map(), () => undefined);

  assert.equal(progress.total, 2, '退回团队任务时删除的任务不计入总格数');
  assert.equal(progress.done, 1, '完成格数等于 completed 任务数');
  assert.equal(progress.active, 1, '进行中格数等于 in_progress 任务数');
});

test('子代理分母包含全部子代，分子只算在跑的', () => {
  const statuses = new Map([
    ['a1', { running: true }],
    ['a2', { running: false }],
  ]);
  const list = listOf({
    s1: {
      values: { subagentCatalog: [{ id: 'a1', mode: 'continuable', name: '审计登录' }, { id: 'a2', mode: 'continuable' }] },
      summary: undefined,
    },
    a1: { values: {}, summary: { id: 'a1', running: true, createdAt: 1000 } },
    a2: { values: {}, summary: { id: 'a2', running: false, createdAt: 900 } },
  });
  list.byId.s1 = { id: 's1', running: true };

  const progress = dspProgressOf({ id: 's1' }, list, statuses, () => undefined);

  assert.equal(progress.subTotal, 2, '分母是在跑与已结束的全部子代理');
  assert.equal(progress.subs.length, 1, '树上只出现在跑的子代理');
  assert.equal(progress.subs[0].name, '审计登录');
});

test('external 模式的子代理不进树也不计入分母', () => {
  const list = listOf({
    s1: { values: { subagentCatalog: [{ id: 'x1', mode: 'external' }] }, summary: { id: 's1' } },
  });

  const progress = dspProgressOf({ id: 's1', running: true }, list, new Map(), () => undefined);

  assert.equal(progress.subTotal, 0, 'external 子代理不进分母');
  assert.equal(progress.subs.length, 0, 'external 子代理不上树');
});

test('在跑但没有任务的会话也展开，计数显 0', () => {
  const list = listOf({
    s1: { values: {}, summary: { id: 's1', running: true } },
  });

  const progress = dspProgressOf({ id: 's1', running: true }, list, new Map(), () => undefined);

  assert.equal(progress.running, true, '运行态从状态表或摘要带到行上');
  assert.equal(progress.total, 0, '没有任务时总数显 0');
  assert.equal(progress.hasWork, false, '没有任务也没有在跑子代理时 hasWork 为 false');
});

test('空闲会话不展开，行保持原生高度', () => {
  const list = listOf({
    s1: { values: {}, summary: { id: 's1', running: false } },
  });

  const progress = dspProgressOf({ id: 's1', running: false }, list, new Map(), () => undefined);

  assert.equal(progress, undefined, '不在跑也没卡在提问的会话不加第二行');
});

test('等你回答的会话即使没有任务也要展开', () => {
  const statuses = new Map([['s1', { pendingInteraction: { kind: 'approval' } }]]);
  const list = listOf({ s1: { values: {}, summary: { id: 's1' } } });

  const progress = dspProgressOf({ id: 's1' }, list, statuses, (kind) => (kind === 'approval' ? 'approval' : undefined));

  assert.equal(progress.ask, true, '挂起提问要让这一行浮出来');
});

test('会话带出当前模型，优先 next 再退 lastUsed', () => {
  const list = listOf({
    s1: {
      values: {
        modelSelection: { next: null, lastUsed: { provider: 'workbuddy', model: 'hy4flash-free' } },
      },
      summary: { id: 's1' },
    },
  });

  const progress = dspProgressOf({ id: 's1', running: true }, list, new Map(), () => undefined);

  assert.equal(progress.model.model, 'hy4flash-free');
});

test('模型名简化：去品牌前缀、削版本 v、后续词取首字母', () => {
  assert.equal(dspShortModel('deepseek-v4.1-flash'), '4.1f');
  assert.equal(dspShortModel('workbuddy/hy4flash-free'), 'hy4flashf');
  assert.equal(dspShortModel(''), '');
});

test('品牌归一化：provider 的常见写法落到 brand-marks.json 的键', () => {
  assert.equal(dspBrandKey('deepseek'), 'deepseek', 'deepseek 品牌直接用原键');
  assert.equal(dspBrandKey('Anthropic'), 'claude', 'anthropic 归一到 claude');
  assert.equal(dspBrandKey('google-gemini'), 'gemini', 'google 前缀归一到 gemini');
  assert.equal(dspBrandKey('tencent/hunyuan'), 'tencent', 'hunyuan 归一到 tencent');
  assert.equal(dspBrandKey('dashscope'), 'qwen', 'dashscope 归一到 qwen');
  assert.equal(dspBrandKey('unknown-vendor'), 'other', '认不出时明确返回 other');
});

test('时长文案分秒与分:秒两档', () => {
  assert.equal(dspDurText(12000), '12s');
  assert.equal(dspDurText(65000), '1:05');
  assert.equal(dspDurText(-1), '');
});

test('已进行时长以当前时刻减去起点，起点缺失时不显示', () => {
  assert.equal(dspElapsedMs({ since: 1000 }, 5000), 4000);
  assert.equal(dspElapsedMs({}, 5000), -1);
});

test('投影读不到时返回 undefined，行退回原样', () => {
  assert.equal(dspProgressOf({ id: 's1' }, undefined, new Map(), () => undefined), undefined);
  assert.equal(dspProgressOf({ id: 's1' }, { projectionsBySession: {}, byId: {} }, new Map(), () => undefined), undefined);
});

test('注入的渲染代码用 dspH 传 children，不直接用 jsx 三段式', async () => {
  const { readFile } = await import('node:fs/promises');
  const bundle = await readFile(new URL('../../backup/dsh-core/work/client.js.patched', import.meta.url), 'utf8');

  assert.ok(bundle.includes('function dspH(type,props,key,children)'), '注入段必须带 dspH 适配层');
  const start = bundle.indexOf('function dspH(type,props,key,children)');
  const end = bundle.indexOf('function sessionNode(', start);
  const injected = bundle.slice(start, end);
  assert.equal(
    injected.includes('react_jsx_runtime.jsx('),
    false,
    'jsx 的 children 在 props 里，按四段式传会被丢弃，注入段只能走 dspH'
  );
});

test('Timeline 活动树只数叶子：组与 retired 不占格，受阻单独计数', () => {
  const list = listOf({
    s1: {
      values: {
        todos: [],
        timeline: {
          activeTreeId: 't1',
          trees: [
            {
              id: 't1',
              title: '受阻进度条',
              tasks: [
                { id: 'a', title: '组', parent: null },
                { id: 'b', title: '定位', parent: 'a', status: 'done' },
                { id: 'c', title: '改色', parent: 'a', status: 'active' },
                { id: 'd', title: '等确认', status: 'blocked' },
                { id: 'e', title: '已撤', status: 'retired' },
              ],
            },
          ],
        },
      },
    },
  });

  const progress = dspProgressOf({ id: 's1', running: true }, list, new Map(), () => undefined);

  assert.equal(progress.total, 3, '父节点与 retired 不计入总格数');
  assert.equal(progress.done, 1, 'done 叶子算完成格');
  assert.equal(progress.active, 1, 'active 叶子算进行中格');
  assert.equal(progress.blocked, 1, '受阻叶子单独计数，不并进进行中');
  assert.deepEqual(progress.states, ['done', 'now', 'blocked'], '段位按任务位置给状态');
});

test('有待办时不读 Timeline，同一件事不数两遍', () => {
  const list = listOf({
    s1: {
      values: {
        todos: [{ content: '写补丁', status: 'in_progress' }],
        timeline: { trees: [{ id: 't1', tasks: [{ id: 'b', status: 'done' }] }] },
      },
    },
  });

  const progress = dspProgressOf({ id: 's1', running: true }, list, new Map(), () => undefined);

  assert.equal(progress.total, 1, '待办优先，Timeline 不参与计数');
  assert.deepEqual(progress.states, ['now'], '段位只用待办那一格');
});

test('Timeline shape 认不出时退回团队任务，不抛错', () => {
  const list = listOf({
    s1: {
      values: {
        todos: [],
        timeline: { trees: 'not-an-array' },
        agentTeam: { tasks: [{ id: 't1', status: 'completed' }, { id: 't2', status: 'in_progress' }] },
      },
    },
  });

  const progress = dspProgressOf({ id: 's1', running: true }, list, new Map(), () => undefined);

  assert.equal(progress.total, 2, 'Timeline 不可读时仍用团队任务');
  assert.equal(progress.done, 1, '团队任务 completed 算完成');
  assert.deepEqual(progress.states, ['done', 'now'], '团队任务同样按位置给状态');
});

test('补丁内联品牌 SVG 并用 dspBrandGlyph 渲染，不再只画首字母', async () => {
  const { readFile } = await import('node:fs/promises');
  const patch = await readFile(new URL('../../backup/dsh-core/repack/patch.mjs', import.meta.url), 'utf8');
  const bundle = await readFile(new URL('../../backup/dsh-core/work/client.js.patched', import.meta.url), 'utf8');

  assert.ok(patch.includes('brand-marks.json'), '补丁脚本要读随包品牌数据');
  assert.ok(bundle.includes('const DSP_BRANDS='), '补丁产物要把品牌数据内联进 bundle');
  assert.ok(bundle.includes('function dspBrandGlyph('), '补丁产物要有 SVG 渲染函数');
  const injected = bundle.slice(bundle.indexOf('function dspH('), bundle.indexOf('function sessionNode('));
  assert.match(injected, /dspBrandGlyph\([^)]*\)/, '模型行要调用 SVG 渲染');
  assert.ok(injected.includes('dangerouslySetInnerHTML'), 'SVG 走 innerHTML 保留 fill 与渐变');
});

test('补丁版本号为 3，旧的 2 版会被判成 stale 需重打', async () => {
  const { detectPatchState } = await import('../../tools/apply-dsh-sidebar-patch.mjs');

  assert.equal(detectPatchState('const dspPatchRevision=2;\nfunction dspProgressOf(a){}'), 'stale', '2 版不能再当本版');
  assert.equal(detectPatchState('const dspPatchRevision=3;\nfunction dspProgressOf(a){}'), 'patched', '3 版才是本版');
});

test('补丁的选择器只引用宿主流里真实存在的行类名', async () => {
  const { readFile } = await import('node:fs/promises');
  const patch = await readFile(new URL('../../backup/dsh-core/repack/patch.mjs', import.meta.url), 'utf8');
  const bundle = await readFile(new URL('../../backup/dsh-core/work/client.js.current', import.meta.url), 'utf8');
  const mapStart = bundle.indexOf('Rows_module_css_default={');
  assert.notEqual(mapStart, -1, '目标 bundle 里要有 Rows 的 CSS 类映射');
  const mapText = bundle.slice(mapStart, bundle.indexOf('}', mapStart));
  const classNames = new Set([...mapText.matchAll(/"([a-zA-Z]+)":`/g)].map((match) => match[1]));
  const suffixes = new Set([...patch.matchAll(/\[class\$=_([a-zA-Z]+)\]/g)].map((match) => match[1]));
  assert.ok(suffixes.size >= 4, `补丁要按 class 后缀钩子选行内元素，实际 ${suffixes.size} 个`);
  for (const suffix of suffixes) {
    assert.ok(classNames.has(suffix), `选择器 [class$=_${suffix}] 在宿主类名里不存在，升级后会静默不命中`);
  }
});
