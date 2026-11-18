// AG-UI executor 走宿主完整发消息链路 apiProxy.sessions.prompt。
// 背景：agent.followup 只是 inbox 投递（dsh-agent-loop/src/agent.ts:180），
// 绕过宿主的 commit/模型调用链路——真机表现为消息不进历史、无逐字回复。
// mobile plugin 生产用 ctx.apiProxy.sessions.prompt（lib/mobile/rpc.js:callSessions）。

import test from 'node:test';
import assert from 'node:assert/strict';

import { createAguiRunExecutor } from '../lib/agui.mjs';

function tick() { return new Promise((r) => setImmediate(r)); }

function harness({ promptImpl, apiProxyAvailable = true } = {}) {
  const calls = { prompt: [], followup: [] };
  const sessions = {
    prompt: promptImpl || (async (req) => { calls.prompt.push(req); return { result: { ok: true, value: {} } }; }),
  };
  const apiProxy = apiProxyAvailable ? { sessions } : null;
  const listeners = {};
  // 假 agents：若 executor 错误地走 followup，会记录到 calls.followup。
  const agents = { get: () => null, resume: async () => ({ agent: { followup: async (m) => calls.followup.push(m) }, dispose: async () => {} }) };
  const ctx = {
    get: (name) => (name === 'apiProxy' ? apiProxy : name === 'agents' ? agents : null),
    apiProxy: apiProxy ?? undefined,
    on: (name, cb) => { (listeners[name] ??= []).push(cb); return () => {}; },
  };
  return { ctx, calls, listeners, apiProxy };
}

function fireAssistantEnd(ctx, listeners, sessionId) {
  for (const cb of listeners['agent/assistant-stream'] ?? []) {
    cb({ agent: { id: sessionId }, frame: { type: 'start' } });
    cb({ agent: { id: sessionId }, frame: { type: 'chunk', chunk: { type: 'text-delta', text: '回复' } } });
    cb({ agent: { id: sessionId }, frame: { type: 'end' } });
  }
}

test('executor 走 apiProxy.sessions.prompt 发消息，不走 agent.followup', async () => {
  const { ctx, calls, listeners } = harness();
  const executor = createAguiRunExecutor(ctx);
  const done = executor({ threadId: 's1', runId: 'r1', text: '你好', messages: [] }, () => {});
  await tick();

  assert.equal(calls.prompt.length, 1, '应调用一次宿主 session.prompt');
  const req = calls.prompt[0];
  assert.equal(typeof req.rpcId, 'string', '请求要带 rpcId');
  assert.equal(req.method, 'session.prompt', '请求 method 必须是 session.prompt');
  assert.equal(req.payload.sessionId, 's1', 'payload.sessionId 是 DSH 会话 id');
  assert.equal(req.payload.content[0].text, '你好', 'payload.content 带用户文本');
  assert.equal(calls.followup.length, 0, '走 prompt 链路后不应再调 agent.followup');

  fireAssistantEnd(ctx, listeners, 's1');
  await done;
});

test('prompt 返回信封 ok:false 时抛出带 code 的错误，让 hub 走 RUN_ERROR', async () => {
  const { ctx, listeners } = harness({
    promptImpl: async () => ({ result: { ok: false, error: { code: 'model-unavailable', message: '模型不可用' } } }),
  });
  const executor = createAguiRunExecutor(ctx, { timeoutMs: 3000 });
  await assert.rejects(
    executor({ threadId: 's2', runId: 'r2', text: '你好', messages: [] }, () => {}),
    /model-unavailable|模型不可用/,
  );
});

test('热会话 assistant-stream 逐字回复经 prompt 链路仍能映射成 AG-UI 事件', async () => {
  const { ctx, calls, listeners } = harness();
  const executor = createAguiRunExecutor(ctx);
  const emitted = [];
  const done = executor({ threadId: 's3', runId: 'r3', text: '讲句话', messages: [] }, (e) => emitted.push(e));
  await tick();
  assert.equal(calls.prompt.length, 1, '消息经 prompt 发出');
  fireAssistantEnd(ctx, listeners, 's3');
  await done;
  assert.deepEqual(emitted.map((e) => e.type), ['TEXT_MESSAGE_START', 'TEXT_MESSAGE_CONTENT', 'TEXT_MESSAGE_END']);
  assert.equal(emitted.find((e) => e.type === 'TEXT_MESSAGE_CONTENT').delta, '回复');
});
