// AG-UI run 执行器：把一次 AG-UI run 桥接到 DSH 的真实宿主服务。
// 用假 ctx 验证：发消息走 agents.resume + followup 对象参数；逐字流映射回 AG-UI 事件；
// 只认本会话的 agent；无关会话的帧不能串进别人的 SSE。

import test from 'node:test';
import assert from 'node:assert/strict';

import { createAguiRunExecutor } from '../lib/agui.mjs';

function fakeCtx({ sessionId = 'session-1', withResume = true } = {}) {
  const calls = { followup: [], steer: [], listeners: {}, offCount: 0 };
  const handle = {
    followup: async (m) => calls.followup.push(m),
    steer: async (m) => calls.steer.push(m),
  };
  const agents = {
    resume: async (sid) => (withResume ? handle : null),
    get: () => null,
  };
  const ctx = {
    listeners: calls.listeners,
    get: (name) => (name === 'agents' ? agents : null),
    on: (name, cb) => {
      (calls.listeners[name] ??= []).push(cb);
      return () => { calls.offCount += 1; };
    },
  };
  return { ctx, calls, sessionId, handle };
}

function fire(ctx, agentId, frame) {
  for (const cb of ctx.listeners?.['agent/assistant-stream'] ?? []) {
    cb({ agent: { id: agentId }, frame });
  }
}

// 让 executor 的流等待循环跑起来后，再投递帧。
function tick() { return new Promise((r) => setImmediate(r)); }

test('executor 用 agents.resume + followup 对象参数发用户消息', async () => {
  const { ctx, calls, sessionId } = fakeCtx();
  const executor = createAguiRunExecutor(ctx);
  const emitted = [];
  const done = executor(
    { threadId: sessionId, runId: 'r1', text: '你好', messages: [] },
    (e) => emitted.push(e),
  );
  await tick();
  assert.equal(calls.followup.length, 1, '应调用一次 followup');
  assert.equal(calls.followup[0].content[0].text, '你好');
  assert.equal(calls.followup[0].source.kind, 'user');

  // 投递本会话的助手流：start → chunk → end，应映射成 AG-UI 事件并结束 run。
  fire(ctx, sessionId, { type: 'start' });
  fire(ctx, sessionId, { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: '你' } });
  fire(ctx, sessionId, { type: 'chunk', chunk: { type: 'text-delta', index: 1, text: '好' } });
  fire(ctx, sessionId, { type: 'end' });
  await done;

  assert.deepEqual(emitted.map((e) => e.type), ['TEXT_MESSAGE_START', 'TEXT_MESSAGE_CONTENT', 'TEXT_MESSAGE_CONTENT', 'TEXT_MESSAGE_END']);
  assert.equal(emitted.filter((e) => e.type === 'TEXT_MESSAGE_CONTENT').map((e) => e.delta).join(''), '你好');
  assert.equal(calls.offCount, 1, 'run 结束后要退订，避免串到下一次');
});

test('executor 忽略无关会话的 assistant-stream 帧', async () => {
  const { ctx, sessionId } = fakeCtx();
  const executor = createAguiRunExecutor(ctx);
  const emitted = [];
  const done = executor(
    { threadId: sessionId, runId: 'r2', text: '测试', messages: [] },
    (e) => emitted.push(e),
  );
  await tick();

  fire(ctx, 'session-OTHER', { type: 'start' });
  fire(ctx, 'session-OTHER', { type: 'chunk', chunk: { type: 'text-delta', text: '串台' } });
  await tick();
  assert.equal(emitted.length, 0, '别的会话不能串进本次 SSE');

  fire(ctx, sessionId, { type: 'start' });
  fire(ctx, sessionId, { type: 'chunk', chunk: { type: 'text-delta', text: '本会话' } });
  fire(ctx, sessionId, { type: 'end' });
  await done;
  assert.ok(emitted.some((e) => e.delta === '本会话'));
  assert.ok(!emitted.some((e) => e.delta === '串台'));
});

test('executor 发不出用户消息时抛错，让 hub 走 RUN_ERROR', async () => {
  const { ctx, sessionId } = fakeCtx({ withResume: false });
  const executor = createAguiRunExecutor(ctx);
  await assert.rejects(
    executor({ threadId: sessionId, runId: 'r3', text: '你好', messages: [] }, () => {}),
    /发不出|send|resume|followup/i,
  );
});
