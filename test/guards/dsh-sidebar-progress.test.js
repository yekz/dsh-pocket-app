// 守卫：侧栏行内「任务进度 + 子代理树」的取数与简化逻辑
// 被测对象是 backup/dsh-core/repack/sidebar-progress.js —— 它同时被注入 DSH 的 client bundle。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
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

test('任务进度只统计未删除的任务，分成完成与进行中', () => {
  const list = listOf({
    s1: {
      values: {
        agentTeam: {
          enabled: true,
          tasks: [
            { id: 't1', status: 'completed' },
            { id: 't2', status: 'in_progress' },
            { id: 't3', status: 'pending' },
            { id: 't4', status: 'deleted' },
          ],
        },
      },
    },
  });

  const progress = dspProgressOf({ id: 's1' }, list, new Map(), () => undefined);

  assert.equal(progress.total, 3, '删除的任务不计入总格数');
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

  const progress = dspProgressOf({ id: 's1' }, list, new Map(), () => undefined);

  assert.equal(progress, undefined, '没有任务、没有在跑子代理、没有提问时整行保持原样');
});

test('等你回答的会话即使没有任务也要展开', () => {
  const statuses = new Map([['s1', { pendingInteraction: { kind: 'approval' } }]]);
  const list = listOf({ s1: { values: {}, summary: { id: 's1' } } });

  const progress = dspProgressOf({ id: 's1' }, list, statuses, (kind) => (kind === 'approval' ? 'approval' : undefined));

  assert.equal(progress.ask, true, '挂起提问要让这一行浮出来');
});

test('在跑会话带出当前模型，优先 next 再退 lastUsed', () => {
  const list = listOf({
    s1: {
      values: {
        agentTeam: { enabled: true, tasks: [{ id: 't1', status: 'completed' }] },
        modelSelection: { next: null, lastUsed: { provider: 'workbuddy', model: 'hy4flash-free' } },
      },
      summary: { id: 's1' },
    },
  });

  const progress = dspProgressOf({ id: 's1' }, list, new Map(), () => undefined);

  assert.equal(progress.model.model, 'hy4flash-free');
});

test('模型名简化：去品牌前缀、削版本 v、后续词取首字母', () => {
  assert.equal(dspShortModel('deepseek-v4.1-flash'), '4.1f');
  assert.equal(dspShortModel('workbuddy/hy4flash-free'), 'hy4flashf');
  assert.equal(dspShortModel(''), '');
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
