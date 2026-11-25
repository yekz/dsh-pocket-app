// 智能体团队（宿主 dsh-agent-team）的插件侧读写：原生壳只能经这里开关团队。
//
// 契约：会话级状态在宿主会话投影 agentTeam.enabled；读走 TeamService.isEnabled(agent)，
// 写走 TeamService.setEnabled(agent, enabled)（只认根会话，宿主自己抛 TEAM_LEAD_REQUIRED）。
// 本测钉住：服务缺失 → available:false（壳隐藏入口，不报错）；解析不到 Agent → 不算可用；
// 新建会话默认开启失败只记日志，绝不让建会话失败。

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveSessionAgent,
  readTeamState,
  setTeamState,
  enableTeamForSession,
} from '../lib/native/team.mjs';

function ctxWith(services) {
  return { get: (name) => services[name] ?? null };
}

test('没有团队服务时读状态回 unavailable，不抛错', async () => {
  assert.deepEqual(await readTeamState(ctxWith({}), 's1'), { available: false, enabled: false });
});

test('有团队服务时读根会话开关', async () => {
  const agent = { id: 'a1' };
  const ctx = ctxWith({
    agentTeams: { isEnabled: (a) => a === agent },
    sessionController: { resolveAgent: async () => ({ agent }) },
  });
  assert.deepEqual(await readTeamState(ctx, 's1'), { available: true, enabled: true });
});

test('服务在但解析不到 Agent：能力可用、状态按关着画', async () => {
  const ctx = ctxWith({
    agentTeams: { isEnabled: () => true },
    sessionController: { resolveAgent: async () => null },
    agents: { get: () => null },
  });
  assert.deepEqual(await readTeamState(ctx, 's1'), { available: true, enabled: false });
});

test('写开关转调宿主 setEnabled 并回目标状态', async () => {
  const calls = [];
  const agent = { id: 'a1' };
  const ctx = ctxWith({
    agentTeams: { setEnabled: async (a, on) => { calls.push([a, on]); } },
    sessionController: { resolveAgent: async () => ({ agent }) },
  });
  assert.deepEqual(await setTeamState(ctx, 's1', true), { available: true, enabled: true });
  assert.deepEqual(calls, [[agent, true]], '必须把根 Agent 与目标状态交给宿主');
});

test('没有团队服务时写开关报 team-unavailable', async () => {
  await assert.rejects(setTeamState(ctxWith({}), 's1', true), (err) => err.code === 'team-unavailable');
});

test('宿主拒绝写入时错误码原样带回', async () => {
  const agent = { id: 'a1' };
  const ctx = ctxWith({
    agentTeams: {
      setEnabled: async () => {
        throw Object.assign(new Error('change Team mode from the root Session'), { code: 'TEAM_LEAD_REQUIRED' });
      },
    },
    sessionController: { resolveAgent: async () => ({ agent }) },
  });
  await assert.rejects(setTeamState(ctx, 's1', false), (err) => err.code === 'TEAM_LEAD_REQUIRED');
});

test('resolveAgent 缺失时退回 agents.get', async () => {
  const agent = { id: 'fallback' };
  const ctx = ctxWith({
    agents: { get: () => agent },
  });
  assert.equal(await resolveSessionAgent(ctx, 's1'), agent);
});

test('新会话默认开启：转调 setEnabled(true)', async () => {
  const calls = [];
  const agent = { id: 'a1' };
  const ctx = ctxWith({
    agentTeams: { setEnabled: async (a, on) => { calls.push([a, on]); } },
    sessionController: { resolveAgent: async () => ({ agent }) },
  });
  assert.deepEqual(await enableTeamForSession(ctx, 's1'), { available: true, enabled: true });
  assert.deepEqual(calls, [[agent, true]]);
});

test('新会话默认开启失败只记日志，不影响建会话', async () => {
  const warnings = [];
  const agent = { id: 'a1' };
  const ctx = ctxWith({
    agentTeams: { setEnabled: async () => { throw new Error('host refuses'); } },
    sessionController: { resolveAgent: async () => ({ agent }) },
  });
  const result = await enableTeamForSession(ctx, 's1', { warn: (msg) => warnings.push(msg) });
  assert.deepEqual(result, { available: true, enabled: false });
  assert.equal(warnings.length, 1, '失败要留下一条可查的日志');
});

test('没有团队服务时新会话默认开启静默跳过', async () => {
  assert.deepEqual(await enableTeamForSession(ctxWith({}), 's1'), { available: false, enabled: false });
});

test('新会话刚建出来 Agent 还没挂时重试，不空转', async () => {
  let attempts = 0;
  const agent = { id: 'late' };
  const calls = [];
  const ctx = ctxWith({
    agentTeams: { setEnabled: async (a, on) => { calls.push([a, on]); } },
    sessionController: {
      resolveAgent: async () => {
        attempts += 1;
        return attempts < 3 ? null : { agent };
      },
    },
  });
  assert.deepEqual(await enableTeamForSession(ctx, 's1'), { available: true, enabled: true });
  assert.deepEqual(calls, [[agent, true]], '等到 Agent 出现后仍要开启');
  assert.ok(attempts >= 3);
});
