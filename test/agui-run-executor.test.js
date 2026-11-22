// AG-UI run 执行器：把一次 AG-UI run 桥接到 DSH 的真实宿主服务。
// 用假 ctx 验证：发消息走 agents.resume({resumeSessionId}) 拿 handle.agent 再 followup 对象参数；
// 逐字流映射回 AG-UI 事件；只认本会话的 agent；无关会话的帧不能串进别人的 SSE。

import test from 'node:test';
import assert from 'node:assert/strict';

import { createAguiRunExecutor } from '../lib/agui.mjs';

function fakeCtx({ sessionId = 'session-1', withResume = true, activeAgent = null } = {}) {
  const calls = { followup: [], steer: [], listeners: {}, offCount: 0, resumeArgs: [], disposeCount: 0 };
  const agent = {
    followup: async (m) => calls.followup.push(m),
    steer: async (m) => calls.steer.push(m),
  };
  // 真实 AgentHandle：agent 在 .agent 下（dsh-agent/README.zh.md:32、dsh-headless/src/index.ts:291）。
  // dispose 释放 write 锁——真实宿主中 resume 拿到的 handle 独占会话写权限直到 dispose
  // （dsh-agent-loop/src/index.ts:788-819），不释放则同会话后续 resume 全被拒。
  const lock = { owned: false };
  const handle = {
    agent,
    dispose: async () => { calls.disposeCount += 1; lock.owned = false; },
  };
  const agents = {
    resume: async (opts) => {
      calls.resumeArgs.push(opts);
      if (!withResume) return null;
      // 模拟真实 API：opts 必须是 {resumeSessionId} 对象。传裸字符串会崩（正是线上 bug）。
      if (!opts || typeof opts !== 'object' || typeof opts.resumeSessionId !== 'string') {
        throw new TypeError("Cannot read properties of undefined (reading 'length')");
      }
      // 模拟 write 锁独占：已有未释放的 handle 时，同会话 resume 被拒（线上 bug 复现）。
      if (lock.owned) {
        throw new Error(`session "${opts.resumeSessionId}" is already owned by an active write handle`);
      }
      lock.owned = true;
      return handle;
    },
    // 热会话：agents.get 返回 registry 里已存在的活跃 agent（宿主 resolveAgent 复用它，
    // 不抢写锁）。冷会话返回 null，走 resume 加载持久化会话。
    get: (id) => (id === sessionId ? activeAgent : null),
  };
  const ctx = {
    listeners: calls.listeners,
    get: (name) => (name === 'agents' ? agents : null),
    on: (name, cb) => {
      (calls.listeners[name] ??= []).push(cb);
      return () => { calls.offCount += 1; };
    },
  };
  return { ctx, calls, sessionId, handle, agent };
}

function fire(ctx, agentId, frame) {
  for (const cb of ctx.listeners?.['agent/assistant-stream'] ?? []) {
    cb({ agent: { id: agentId }, frame });
  }
}

// 让 executor 的流等待循环跑起来后，再投递帧。
function tick() { return new Promise((r) => setImmediate(r)); }

test('executor 用 agents.resume({resumeSessionId}) 拿 handle.agent 再 followup 对象参数发用户消息', async () => {
  const { ctx, calls, sessionId } = fakeCtx();
  const executor = createAguiRunExecutor(ctx);
  const emitted = [];
  const done = executor(
    { threadId: sessionId, runId: 'r1', text: '你好', messages: [] },
    (e) => emitted.push(e),
  );
  await tick();
  assert.equal(calls.resumeArgs.length, 1, '应调用一次 resume');
  assert.equal(typeof calls.resumeArgs[0], 'object', 'resume 参数必须是对象，不是裸字符串');
  assert.equal(calls.resumeArgs[0].resumeSessionId, sessionId, 'resume 必须传 resumeSessionId');
  assert.equal(calls.followup.length, 1, '应通过 handle.agent 调用一次 followup');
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

test('每轮 run 结束都 dispose handle 释放 write 锁，同会话才能连续发第二条消息', async () => {
  const { ctx, calls, sessionId } = fakeCtx();
  const executor = createAguiRunExecutor(ctx);

  // 第一轮：走完整流，结束后应 dispose。
  const done1 = executor(
    { threadId: sessionId, runId: 'lock-1', text: '第一条', messages: [] },
    () => {},
  );
  await tick();
  fire(ctx, sessionId, { type: 'start' });
  fire(ctx, sessionId, { type: 'end' });
  await done1;
  assert.equal(calls.disposeCount, 1, '第一轮结束必须 dispose handle 释放 write 锁');

  // 第二轮：若锁没释放，resume 会被拒 already owned——这正是线上 bug。
  const done2 = executor(
    { threadId: sessionId, runId: 'lock-2', text: '第二条', messages: [] },
    () => {},
  );
  await tick();
  assert.equal(calls.resumeArgs.length, 2, '第二轮应能再次 resume 同一会话（锁已释放）');
  assert.equal(calls.followup.length, 2, '第二条消息应成功进入 agent');
  fire(ctx, sessionId, { type: 'start' });
  fire(ctx, sessionId, { type: 'end' });
  await done2;
  assert.equal(calls.disposeCount, 2, '第二轮结束也要 dispose');
});

test('followup 的消息是完整 UserMessage：带 id 与 role，否则写入日志校验失败（seq 502 根因）', async () => {
  const { ctx, calls, sessionId } = fakeCtx();
  const executor = createAguiRunExecutor(ctx);
  const done = executor(
    { threadId: sessionId, runId: 'shape-1', text: '带身份的消息', messages: [] },
    () => {},
  );
  await tick();
  assert.equal(calls.followup.length, 1);
  const msg = calls.followup[0];
  // 宿主 dsh-session/src/index.ts:344-348 校验 user/message 必须有非空 id、role='user'、source.kind。
  // followup 原样透传（agent.ts:180），裸对象 {content,source} 会写出缺 id 的脏事件，
  // 下次 resume 报 "session event at seq N lacks an identified message"。
  assert.equal(typeof msg.id, 'string', '消息必须有 id 字符串');
  assert.ok(msg.id.length > 0, '消息 id 不能为空');
  assert.equal(msg.role, 'user', '消息必须有 role=user');
  assert.equal(msg.source?.kind, 'user', '消息 source.kind 必须是 user');
  // 收尾
  for (const cb of ctx.listeners['agent/assistant-stream'] ?? []) {
    cb({ agent: { id: sessionId }, frame: { type: 'start' } });
    cb({ agent: { id: sessionId }, frame: { type: 'end' } });
  }
  await done;
});

test('含工具调用的 attempt 不收尾，等下一段无工具调用的 end 才 settle', async () => {
  const { ctx, calls, sessionId } = fakeCtx();
  const executor = createAguiRunExecutor(ctx);
  const emitted = [];
  let settled = false;
  const done = executor(
    { threadId: sessionId, runId: 'multi-1', text: '帮我查', messages: [] },
    (e) => emitted.push(e),
  ).then(() => { settled = true; });
  await tick();

  // 第一段：reasoning + tool-call，然后 end。不应收尾。
  fire(ctx, sessionId, { type: 'start', attemptId: 's:1' });
  fire(ctx, sessionId, { type: 'chunk', chunk: { type: 'reasoning-delta', index: 0, text: '想一下' } });
  fire(ctx, sessionId, { type: 'chunk', chunk: { type: 'block-end', index: 0, block: { type: 'reasoning', text: '想一下' } } });
  fire(ctx, sessionId, { type: 'chunk', chunk: { type: 'tool-call-delta', index: 1, id: 'call-a', name: 'bash', argumentsDelta: '{}' } });
  fire(ctx, sessionId, { type: 'chunk', chunk: { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'call-a', name: 'bash', arguments: '{}' } } });
  fire(ctx, sessionId, { type: 'end' });
  await tick();
  assert.equal(settled, false, '含工具调用的段结束不能直接收尾');
  assert.equal(calls.offCount, 0, '未收尾时不能退订');

  // 第二段：工具执行后的最终正文，无工具调用，end 才收尾。
  fire(ctx, sessionId, { type: 'start', attemptId: 's:2' });
  fire(ctx, sessionId, { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: '查到了' } });
  fire(ctx, sessionId, { type: 'end' });
  await done;
  assert.equal(settled, true, '无工具调用的段结束应收尾');
  assert.equal(calls.offCount, 1, '收尾后要退订');
  assert.ok(emitted.some((e) => e.type === 'REASONING_MESSAGE_START'), '要发出思考事件');
  assert.ok(emitted.some((e) => e.type === 'TOOL_CALL_START'), '要发出工具调用事件');
  assert.ok(emitted.some((e) => e.type === 'TEXT_MESSAGE_CONTENT' && e.delta === '查到了'), '要发出工具执行后的正文');
});

test('热会话复用 agents.get 的活跃 agent，不 resume 抢写锁（线上 already-owned 根因）', async () => {
  // 宿主 session.prompt 用 resolveAgent：先 agents.get 复用活跃 agent，拿不到才 resume。
  // 无条件 resume 会对已有 agent 的会话撞 "already owned by an active write handle"。
  const activeAgent = {
    followup: async (m) => callsHot.followup.push(m),
    steer: async (m) => callsHot.steer.push(m),
  };
  const callsHot = { followup: [], resumeArgs: [], disposeCount: 0 };
  const agents = {
    get: (id) => (id === 'session-hot' ? activeAgent : null),
    resume: async (opts) => {
      callsHot.resumeArgs.push(opts);
      throw new Error('不应走到 resume：热会话应复用 agents.get 的活跃 agent');
    },
  };
  const listeners = {};
  const ctx = {
    get: (name) => (name === 'agents' ? agents : null),
    on: (name, cb) => { (listeners[name] ??= []).push(cb); return () => {}; },
  };
  const executor = createAguiRunExecutor(ctx);
  const done = executor(
    { threadId: 'session-hot', runId: 'hot-1', text: '热会话发消息', messages: [] },
    () => {},
  );
  await tick();
  assert.equal(callsHot.resumeArgs.length, 0, '热会话不应调用 resume（避免抢写锁）');
  assert.equal(callsHot.followup.length, 1, '应直接对活跃 agent followup');
  assert.equal(callsHot.followup[0].content[0].text, '热会话发消息');
  assert.ok(callsHot.followup[0].id, '热会话消息同样要带 id（完整 UserMessage）');
  assert.equal(callsHot.followup[0].role, 'user');
  // 收尾：投递本会话的流让 run 结束。
  for (const cb of listeners['agent/assistant-stream'] ?? []) {
    cb({ agent: { id: 'session-hot' }, frame: { type: 'start' } });
    cb({ agent: { id: 'session-hot' }, frame: { type: 'end' } });
  }
  await done;
});
