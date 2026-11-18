// AG-UI 协议端点（实验）：把 DSH 会话桥接到 AG-UI 事件流。
//
// 前端（CopilotKit 的 HttpAgent）POST messages → 本端点；本端点把用户输入交给
// startRun（由 lib/index.js 注入的真实宿主发消息实现），并把助手逐字流映射成
// AG-UI 事件，以 SSE 回给前端。本地短路、不转发上游，鉴权在代理统一层做过。

import { randomUUID } from 'node:crypto';

/**
 * 构造完整 UserMessage。宿主 dsh-session/src/index.ts:344-348 校验 user/message 事件
 * 必须有非空 id、role='user'、source.kind；agent.followup 原样透传不包装
 * （dsh-agent-loop/src/agent.ts:180），裸对象 {content,source} 会写出缺 id 的脏事件，
 * 下次 resume 报 "session event at seq N lacks an identified message"。
 * 宿主 session.prompt 内部用 createUserMessage 补 id/role，我们绕过它就得自己补。
 */
function userMessage(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: String(text ?? '') }],
    source: { kind: 'user' },
  };
}

/** AG-UI run 端点路径（本地短路）。 */
export const AGUI_RUN_PATH = '/__dsh-pocket/agui/run';

/**
 * assistant-stream 的 frame → AG-UI 文本消息事件（纯函数，便于测试）。
 * 只处理文本增量：start/chunk(text-delta)/end，其余返回 null。
 * @param {any} frame DSH agent/assistant-stream 的 frame。
 * @param {{messageId:string, threadId?:string, runId?:string}} meta 事件归属。
 * @returns {object|null} AG-UI 事件对象；非文本帧返回 null。
 */
export function aguiEventFromAssistantFrame(frame, meta) {
  if (!frame || typeof frame.type !== 'string') return null;
  const base = { messageId: meta.messageId, ...(meta.threadId ? { threadId: meta.threadId } : {}), ...(meta.runId ? { runId: meta.runId } : {}) };
  if (frame.type === 'start') return { type: 'TEXT_MESSAGE_START', role: 'assistant', ...base };
  if (frame.type === 'end') return { type: 'TEXT_MESSAGE_END', ...base };
  if (frame.type === 'chunk' && frame.chunk?.type === 'text-delta') {
    return { type: 'TEXT_MESSAGE_CONTENT', delta: String(frame.chunk.text ?? ''), ...base };
  }
  return null;
}

/**
 * 从 AG-UI messages 里取最后一条 user 文本（兼容字符串与 content 数组）。
 * @param {any[]} messages AG-UI RunAgentInput.messages。
 * @returns {string} 用户文本；没有就空字符串。
 */
export function extractUserText(messages) {
  if (!Array.isArray(messages)) return '';
  let text = '';
  for (const m of messages) {
    if (m?.role !== 'user') continue;
    const c = m.content;
    if (typeof c === 'string') text = c;
    else if (Array.isArray(c)) {
      const part = c.find((p) => p?.type === 'text' && typeof p.text === 'string');
      if (part) text = part.text;
    }
  }
  return text;
}

/**
 * 创建 AG-UI 中枢。startRun 由插件侧注入，拿到 (input, emit) 两个参数：
 *   - input: { threadId, runId, text, messages }
 *   - emit(event): 推一个 AG-UI 事件对象进 SSE；中枢自动补 RUN_STARTED/FINISHED。
 *
 * historyOnly 分支（历史回放）：input.historyOnly === true 时不调 startRun
 * （不发消息、不占会话 write 锁），改调 loadHistory({threadId,runId,sessionId})
 * 拿 AG-UI Message[]，以标准 MESSAGES_SNAPSHOT 事件回给前端挂载初始消息。
 *
 * @param {{startRun?:(input:object, emit:(e:object)=>void)=>Promise<object|void>,
 *          loadHistory?:((input:object)=>Promise<object[]>)|null, log?:object}} options
 */
export function createAguiHub({ startRun = async () => ({}), loadHistory = null, log = null } = {}) {
  let stopped = false;

  async function handleRequest(req, res) {
    const path = String(req.url ?? '').split('?')[0];
    if (path !== AGUI_RUN_PATH || req.method !== 'POST') {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end('{"error":"not-found"}');
      return;
    }
    let raw = '';
    try {
      for await (const c of req) {
        raw += c;
        if (raw.length > 1024 * 1024) throw new Error('body too large | 请求体过大');
      }
      const input = raw ? JSON.parse(raw) : {};
      const threadId = String(input.threadId ?? '');
      const runId = String(input.runId ?? '');
      // sessionId 是 DSH 会话 id，由本地页 IPC shim 注入；与 CopilotKit 内部 threadId 分开。
      // threadId 留给事件回传（CopilotKit 按它对事件归属），sessionId 用于 agents.resume。
      const sessionId = String(input.sessionId ?? '');
      const text = extractUserText(input.messages) || String(input.text ?? '');

      // 访问日志：本地页经 IPC 桥转发，端点是否被调到无法从别处看出（Rust 桥不打日志）。
      // 排障「点了发送但没回复」时，这条日志一锤定音区分「没到插件」与「到了但执行失败」。
      log?.info?.(`dsh-pocket: agui run historyOnly=${input.historyOnly === true} session=${sessionId || '-'} thread=${threadId || '-'} | AG-UI 请求到达`);

      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      res.write('retry: 3000\n\n');
      const emit = (event) => {
        if (stopped || res.destroyed) return;
        try { res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`); }
        catch { /* 连接已断开 */ }
      };
      emit({ type: 'RUN_STARTED', threadId, runId });
      try {
        if (input.historyOnly === true) {
          if (typeof loadHistory !== 'function') {
            throw new Error('历史回放不可用：loadHistory 未注入 | history replay unavailable');
          }
          const messages = await loadHistory({ threadId, runId, sessionId });
          emit({ type: 'MESSAGES_SNAPSHOT', threadId, runId, messages: Array.isArray(messages) ? messages : [] });
        } else {
          await startRun({ threadId, runId, sessionId, text, messages: input.messages ?? [] }, emit);
        }
        emit({ type: 'RUN_FINISHED', threadId, runId });
      } catch (err) {
        log?.warn?.(`dsh-pocket: agui run failed | AG-UI 运行失败: ${err?.message ?? err}`);
        emit({ type: 'RUN_ERROR', threadId, runId, message: String(err?.message ?? err) });
      }
      res.end();
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ error: 'invalid-input', message: String(err?.message ?? err) }));
      } else {
        try { res.end(); } catch { /* 已断开 */ }
      }
    }
  }

  return { handleRequest, stop: () => { stopped = true; } };
}

/**
 * 创建 run 执行器：把一次 AG-UI run 桥接到 DSH 真实宿主服务。
 *
 * 关键事实（B0 实测 + DSH 文档 + 真机 curl 坐实）：
 *   - 主会话 agent 不在 agents.get 的键里，必须 agents.resume({resumeSessionId}) 拿 handle，
 *     再取 handle.agent；传裸字符串会让宿主解构出 undefined 并在内部 .length 崩溃；
 *   - followup 收对象参数 {content:[{type:'text',text}],source:{kind:'user'}}；
 *   - 逐字流来自 ctx.on('agent/assistant-stream', ({agent,frame})=>...)，frame 是
 *     start/chunk(text-delta)/end；这是进程本地事件，全局订阅无需 inject。
 *
 * @param {object} ctx DSH 插件上下文（有 get/on 两个方法）。
 * @param {{timeoutMs?:number}} [options] 一轮最长等待（默认 120s），超时就收尾，不让 SSE 永久挂着。
 * @returns {(input:{threadId:string,runId:string,text:string}, emit:(e:object)=>void)=>Promise<void>}
 */
export function createAguiRunExecutor(ctx, { timeoutMs = 120000 } = {}) {
  return async function run(input, emit) {
    const threadId = String(input.threadId ?? '');
    const runId = String(input.runId ?? '');
    // DSH 会话 id：本地页注入。优先用它 resume 与过滤 agent；没有就退回 threadId
    // （直接调用端点、sessionId === threadId 的场景）。
    const sessionId = String(input.sessionId ?? input.threadId ?? '');
    const messageId = `msg-${runId || 'run'}-${Math.random().toString(36).slice(2, 8)}`;
    let off = null;
    let timer = null;
    let finish = null;
    // resume 拿到的 AgentHandle 独占会话 write 锁（dsh-agent-loop/src/index.ts:788-819）。
    // run 结束必须 dispose 释放，否则同会话后续 resume 全被拒
    // "session ... is already owned by an active write handle"——历史流和发消息会同时卡死。
    let handle = null;
    // dispose 的完成态：startRun 必须等它结束再返回，hub 的 RUN_FINISHED/RUN_ERROR
    // 才会在 write 锁释放后发出，前端收到结束事件再发下一条就不会撞锁。
    let disposeDone = Promise.resolve();
    const done = new Promise((resolve) => { finish = resolve; });
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { off?.(); } catch { /* 退订失败不影响收尾 */ }
      if (handle) {
        disposeDone = Promise.resolve()
          .then(() => handle.dispose?.())
          .catch(() => {}); // dispose 失败也不挂起本轮
      }
      finish();
    };

    const onStream = (payload) => {
      const agent = payload?.agent;
      const frame = payload?.frame;
      const agentId = String(agent?.id ?? agent?.session?.id ?? '');
      // 只认本会话的 agent：别的会话/子代理不能串进这条 run 的 SSE。
      // 用 sessionId（DSH 会话 id）比对，不是 CopilotKit 的 threadId。
      if (agentId && sessionId && agentId !== sessionId) return;
      const event = aguiEventFromAssistantFrame(frame, { messageId, threadId, runId });
      if (!event) return;
      emit(event);
      if (event.type === 'TEXT_MESSAGE_END') settle();
    };
    // 先订阅再发消息：避免 followup 后第一帧还没订阅就漏掉。
    if (typeof ctx.on === 'function') off = ctx.on('agent/assistant-stream', onStream);
    timer = setTimeout(settle, timeoutMs);
    timer.unref?.();

    try {
      const agents = (typeof ctx.get === 'function' ? ctx.get('agents') : null) ?? ctx.agents;
      if (!agents) {
        throw new Error('发不出用户消息：agents 服务不可用 | cannot send message');
      }
      // 宿主自己的 session.prompt 用 resolveAgent（dsh-api-session-controller/lib/index.js:890）：
      // 先 agents.get 复用 registry 里的活跃 agent，拿不到才 resume 持久化会话。
      // 无条件 resume 会对已有活跃 agent 的会话撞
      // "session ... is already owned by an active write handle"——热会话发失败的线上根因。
      // 热会话的 agent 归宿主 registry 持有，我们不拥有它，绝不能 dispose；
      // 只有冷会话 resume 拿到的 handle 才在 settle 里 dispose 释放写锁。
      let agent = null;
      if (typeof agents.get === 'function') {
        try { agent = agents.get(sessionId); } catch { agent = null; }
      }
      if (agent && typeof agent.followup === 'function') {
        agent.followup(userMessage(input.text));
      } else {
        if (typeof agents.resume !== 'function') {
          throw new Error('发不出用户消息：agents.resume 不可用 | cannot send message');
        }
        // resume 收 ResumeAgentOptions 对象 {resumeSessionId}，不是裸 sessionId 字符串。
        // 传字符串会让宿主解构出 undefined.resumeSessionId，内部读 .length 崩溃。
        handle = await agents.resume({ resumeSessionId: sessionId });
        // followup 在 handle.agent 上（AgentHandle 结构），不在 handle 本身。
        const cold = handle?.agent;
        if (!cold || typeof cold.followup !== 'function') {
          throw new Error('发不出用户消息：agents.resume 未返回可用 agent | cannot send message');
        }
        cold.followup(userMessage(input.text));
      }
    } catch (err) {
      settle();
      throw err;
    }

    await done;
    // 等 write 锁真正释放再返回，确保 hub 发出的 RUN_FINISHED/RUN_ERROR
    // 出现在锁释放之后；前端据此再发下一条不会撞 already-owned 错误。
    await disposeDone;
  };
}
