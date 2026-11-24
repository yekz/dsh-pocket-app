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
 * 有状态的 assistant-stream 帧 → AG-UI 事件映射器。
 *
 * DSH 一段 attempt 的 chunk 按块 index 交错：同类型 delta 共用 index（块索引，
 * 非递增计数器）。text/reasoning 各用单一 lane 聚合连续 delta；tool-call 按 id
 * 分 lane。block-end 带完整 ContentBlock 收口。AG-UI 强制每个消息/工具调用严格
 * START → CONTENT/ARGS → END，且 RUN_FINISHED 前必须全部关闭。
 *
 * @param {{messageId:string, threadId?:string, runId?:string}} meta 事件归属。
 * @returns {{push:(frame:any)=>object[], attemptHadToolCall:boolean}} 映射器。
 */
export function createAssistantStreamMapper(meta) {
  const base = { ...(meta.threadId ? { threadId: meta.threadId } : {}), ...(meta.runId ? { runId: meta.runId } : {}) };
  const rootId = String(meta.messageId ?? 'msg');
  let seq = 0;
  let textLane = null;
  let reasonLane = null;
  let toolLanes = new Map();
  const mapper = {
    attemptHadToolCall: false,
    push(frame) {
      if (!frame || typeof frame.type !== 'string') return [];
      if (frame.type === 'start') {
        const out = closeAll();
        mapper.attemptHadToolCall = false;
        return out;
      }
      if (frame.type === 'chunk') return handleChunk(frame.chunk);
      if (frame.type === 'end') return closeAll();
      return [];
    },
  };
  return mapper;

  // 每条 lane 全局唯一 id：同一 attempt 内也可能出现多个同类块（text→tool→text），
  // 复用 id 会违反 AG-UI START/END 唯一性约束，故用递增序号。
  function nextId(kind) {
    seq += 1;
    return `${rootId}-${kind}-${seq}`;
  }

  function makeLane(kind, name) {
    return { kind, id: nextId(kind), name: name || '', opened: false, hasDelta: false };
  }

  function startEvent(lane) {
    if (lane.kind === 'text') return { type: 'TEXT_MESSAGE_START', messageId: lane.id, role: 'assistant', ...base };
    if (lane.kind === 'reasoning') return { type: 'REASONING_MESSAGE_START', messageId: lane.id, role: 'reasoning', ...base };
    return {
      type: 'TOOL_CALL_START', toolCallId: lane.id, toolCallName: lane.name || '',
      parentMessageId: `${rootId}-assistant`, ...base,
    };
  }

  function contentEvent(lane, delta) {
    if (lane.kind === 'text') return { type: 'TEXT_MESSAGE_CONTENT', messageId: lane.id, delta, ...base };
    if (lane.kind === 'reasoning') return { type: 'REASONING_MESSAGE_CONTENT', messageId: lane.id, delta, ...base };
    return { type: 'TOOL_CALL_ARGS', toolCallId: lane.id, delta, ...base };
  }

  function endEvent(lane) {
    if (lane.kind === 'text') return { type: 'TEXT_MESSAGE_END', messageId: lane.id, ...base };
    if (lane.kind === 'reasoning') return { type: 'REASONING_MESSAGE_END', messageId: lane.id, ...base };
    return { type: 'TOOL_CALL_END', toolCallId: lane.id, ...base };
  }

  function open(lane, out) {
    if (lane.opened) return;
    out.push(startEvent(lane));
    lane.opened = true;
  }

  function close(lane, out) {
    if (!lane || !lane.opened) return;
    out.push(endEvent(lane));
    lane.opened = false;
  }

  function closeAll() {
    const out = [];
    close(textLane, out);
    close(reasonLane, out);
    for (const lane of toolLanes.values()) close(lane, out);
    textLane = null;
    reasonLane = null;
    toolLanes = new Map();
    return out;
  }

  function handleChunk(chunk) {
    const out = [];
    if (!chunk || typeof chunk !== 'object' || typeof chunk.type !== 'string') return out;
    if (chunk.type === 'text-delta') {
      if (!textLane) textLane = makeLane('text');
      open(textLane, out);
      textLane.hasDelta = true;
      out.push(contentEvent(textLane, String(chunk.text ?? '')));
      return out;
    }
    if (chunk.type === 'reasoning-delta') {
      if (!reasonLane) reasonLane = makeLane('reasoning');
      open(reasonLane, out);
      reasonLane.hasDelta = true;
      out.push(contentEvent(reasonLane, String(chunk.text ?? '')));
      return out;
    }
    if (chunk.type === 'tool-call-delta') {
      mapper.attemptHadToolCall = true;
      const key = String(chunk.id ?? `call-${toolLanes.size}`);
      let lane = toolLanes.get(key);
      if (!lane) {
        lane = makeLane('tool-call', chunk.name);
        toolLanes.set(key, lane);
      } else if (!lane.opened && chunk.name) lane.name = String(chunk.name);
      open(lane, out);
      lane.hasDelta = true;
      out.push(contentEvent(lane, String(chunk.argumentsDelta ?? '')));
      return out;
    }
    if (chunk.type === 'block-end') {
      const block = chunk.block;
      const kind = block?.type;
      if (kind === 'text') {
        if (!textLane) textLane = makeLane('text');
        open(textLane, out);
        if (!textLane.hasDelta && block.text) out.push(contentEvent(textLane, String(block.text)));
        close(textLane, out);
        textLane = null;
      } else if (kind === 'reasoning') {
        if (!reasonLane) reasonLane = makeLane('reasoning');
        open(reasonLane, out);
        if (!reasonLane.hasDelta && block.text) out.push(contentEvent(reasonLane, String(block.text)));
        close(reasonLane, out);
        reasonLane = null;
      } else if (kind === 'tool-call') {
        mapper.attemptHadToolCall = true;
        const key = String(block.id ?? `call-${toolLanes.size}`);
        let lane = toolLanes.get(key);
        if (!lane) {
          lane = makeLane('tool-call', block.name);
          toolLanes.set(key, lane);
        } else if (!lane.opened && block.name) lane.name = String(block.name);
        open(lane, out);
        if (!lane.hasDelta && block.arguments) out.push(contentEvent(lane, String(block.arguments)));
        close(lane, out);
        toolLanes.delete(key);
      }
      return out;
    }
    if (chunk.type === 'usage') {
      // 网页模式的总结卡片要 token 数据；AG-UI 标准没有 usage 事件，这里补一个自定义
      // USAGE 事件，归属字段沿用同文件其它 emit 的 base，前端按 threadId/runId 归位。
      out.push({ type: 'USAGE', usage: chunk.usage, ...base });
      return out;
    }
    // block-start / finish 不产生事件。
    return out;
  }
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
 * 把一个 AG-UI content part 归一成 DSH part（或 null=丢弃）。
 * 同时认两种形状：
 *  ① 旧扁平：{type:'image', data:'<base64>', mediaType, name}（attachment-fetch 自造）；
 *  ② AG-UI 1.1 信封：CopilotKit 1.88 createAttachmentContent 生成的
 *     {type:'image', source:{type:'data',value,mimeType}, metadata:{filename}}。
 * 信封的 url/file source 只带引用不带字节，宿主 prompt 要内联 base64，故降级成
 * 文本描述，绝不硬塞空 data（否则宿主解出空图，比明确提示更糟）。
 * @param {any} p AG-UI content part。
 * @returns {object|null} DSH content part。
 */
function normalizeContentPart(p) {
  if (!p || typeof p !== 'object') return null;
  if (p.type === 'text' && typeof p.text === 'string') {
    return { type: 'text', text: p.text };
  }
  const src = p.source;
  if (src && typeof src === 'object') {
    const meta = p.metadata && typeof p.metadata === 'object' ? p.metadata : {};
    const filename = typeof meta.filename === 'string' ? meta.filename : '';
    const mimeType = typeof src.mimeType === 'string' && src.mimeType ? src.mimeType : '';
    if (src.type === 'data' && typeof src.value === 'string' && src.value) {
      if (p.type === 'image') {
        return {
          type: 'image',
          mediaType: mimeType || 'image/png',
          data: src.value,
          ...(filename ? { name: filename } : {}),
        };
      }
      // document/audio/video 宿主 prompt 不认，降级成带文件名的文本描述保住内容。
      if (p.type === 'document' || p.type === 'audio' || p.type === 'video') {
        return {
          type: 'text',
          text: `[附件 ${filename || p.type} (${mimeType || 'application/octet-stream'})]\n${src.value}`,
        };
      }
      return null;
    }
    // url/file 只带引用：给宿主一句可见说明，不假装是内联图片。
    if ((src.type === 'url' || src.type === 'file') && typeof src.value === 'string' && src.value) {
      const label = p.type === 'image' ? '图片' : (p.type === 'document' ? '附件' : p.type);
      return { type: 'text', text: `[${label} ${src.type} ${src.value}]` };
    }
    return null;
  }
  // 旧扁平 image 格式。
  if (p.type === 'image' && typeof p.data === 'string' && p.data) {
    return {
      type: 'image',
      mediaType: typeof p.mediaType === 'string' && p.mediaType ? p.mediaType : 'image/png',
      data: p.data,
      ...(typeof p.name === 'string' && p.name ? { name: p.name } : {}),
    };
  }
  return null;
}

/**
 * 从 AG-UI messages 的最后一个 user 消息提取 DSH content parts（文本 + 图片）。
 * 宿主 session.prompt 只接受内联 base64 的 image part（mobile plugin
 * uploads.js:652-669 inlineUploadedImageBlocks），故 image.data 必须是 base64 串。
 * 纯文本（无 part 数组）走 fallbackText 兜底。
 * @param {any[]} messages AG-UI RunAgentInput.messages。
 * @param {string} fallbackText executor 解析出的 input.text。
 * @returns {object[]} DSH content parts。
 */
export function contentPartsOf(messages, fallbackText = '') {
  let last = null;
  if (Array.isArray(messages)) {
    for (const m of messages) if (m?.role === 'user') last = m;
  }
  if (!last) return [{ type: 'text', text: String(fallbackText ?? '') }];
  const content = last.content;
  // 字符串纯文本。
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  if (!Array.isArray(content)) return [{ type: 'text', text: String(fallbackText ?? '') }];
  const parts = [];
  for (const p of content) {
    const part = normalizeContentPart(p);
    if (part) parts.push(part);
  }
  return parts.length ? parts : [{ type: 'text', text: String(fallbackText ?? '') }];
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
          // 分页游标：首屏只带 maxMessages；上拉加载带 beforeSeq（最早一条的 seq）。
          // 读 body 的 beforeSeq/maxMessages（int，非法值丢弃），透传给 loadHistory。
          const beforeSeq = Number.isSafeInteger(input.beforeSeq) ? input.beforeSeq : undefined;
          const maxMessages = Number.isSafeInteger(input.maxMessages) && input.maxMessages > 0
            ? input.maxMessages
            : undefined;
          const page = await loadHistory({
            threadId, runId, sessionId,
            ...(beforeSeq !== undefined ? { beforeSeq } : {}),
            ...(maxMessages !== undefined ? { maxMessages } : {}),
          });
          // 兼容两种返回：旧宿主 loadHistory 返回 Message[]；新分页返回
          // {messages,hasMore,oldestSeq}。快照事件带上分页元数据供前端上拉加载。
          const isPage = page && !Array.isArray(page) && Array.isArray(page.messages);
          const messages = Array.isArray(page) ? page : (isPage ? page.messages : []);
          emit({
            type: 'MESSAGES_SNAPSHOT', threadId, runId,
            messages,
            hasMore: isPage ? page.hasMore === true : false,
            oldestSeq: isPage ? (Number.isSafeInteger(page.oldestSeq) ? page.oldestSeq : null) : null,
          });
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

    // 有状态映射器：一段 attempt 内可能交错 reasoning / tool-call / text，
    // text/reasoning 单 lane 聚合、tool-call 按 id 分 lane，严格 START/END 配对；
    // 跨 attempt 用新 messageId 避免 id 冲突。
    const mapper = createAssistantStreamMapper({ messageId, threadId, runId });
    const onStream = (payload) => {
      const agent = payload?.agent;
      const frame = payload?.frame;
      const agentId = String(agent?.id ?? agent?.session?.id ?? '');
      // 只认本会话的 agent：别的会话/子代理不能串进这条 run 的 SSE。
      // 用 sessionId（DSH 会话 id）比对，不是 CopilotKit 的 threadId。
      if (agentId && sessionId && agentId !== sessionId) return;
      const events = mapper.push(frame);
      for (const event of events) emit(event);
      // 收尾策略（方案一）：本段 attempt 含工具调用就不收尾。
      // 工具执行后宿主会再发一段正文流，那段 end 才 settle；否则会截断回复。
      // 正常消息无工具调用，第一个 end 即收尾，零延迟。
      if (frame?.type === 'end' && !mapper.attemptHadToolCall) settle();
    };
    // 先订阅再发消息：避免 followup 后第一帧还没订阅就漏掉。
    if (typeof ctx.on === 'function') off = ctx.on('agent/assistant-stream', onStream);
    timer = setTimeout(settle, timeoutMs);
    timer.unref?.();

    try {
      // 首选宿主完整发消息链路 apiProxy.sessions.prompt（mobile plugin 生产路径，
      // lib/mobile/rpc.js:callSessions）。它负责把 user 消息 commit 进会话日志、调模型、
      // 产出 assistant 流——这是历史能持久化的前提。
      // agent.followup 只是 inbox 投递（dsh-agent-loop/src/agent.ts:180），绕过上面的链路：
      // 真机表现为消息不进历史、无逐字回复，故仅作旧宿主 fallback。
      const apiProxy = (typeof ctx.get === 'function' ? ctx.get('apiProxy') : null) ?? ctx.apiProxy;
      const prompt = apiProxy?.sessions?.prompt;
      if (typeof prompt === 'function') {
        const rpcId = `agui-${runId || randomUUID()}`;
        // signal 必须显式传：宿主内部直接读 signal.aborted，不传就抛（mobile plugin
        // lib/mobile/rpc.js:callSessions 的同款教训）。这里不主动取消，用永不 abort 的信号。
        const signal = new AbortController().signal;
        // 透传文本 + 图片 part：CopilotKit 输入框附的图以 image content-part 进
        // RunAgentInput.messages，宿主 prompt 只收内联 base64（见 contentPartsOf）。
        const content = contentPartsOf(input.messages, input.text);
        const resp = await prompt.call(apiProxy.sessions, {
          rpcId,
          method: 'session.prompt',
          // requestId 让宿主把 user 事件的 source.requestId 标成我们这发，便于幂等认领。
          payload: { sessionId, content, requestId: rpcId },
        }, signal);
        // apiProxy 回执信封：{result:{ok:true,value}} | {result:{ok:false,error:{code,message}}}。
        if (resp?.result?.ok === false) {
          const err = resp.result.error ?? {};
          throw new Error(`${err.code || 'prompt-error'}: ${err.message || '发消息失败'}`);
        }
      } else {
        // fallback（旧宿主 / 无 apiProxy）：直接 agents.followup。
        // 宿主自己的 session.prompt 用 resolveAgent：先 agents.get 复用 registry 活跃 agent，
        // 拿不到才 resume。无条件 resume 会撞 "already owned by an active write handle"。
        const agents = (typeof ctx.get === 'function' ? ctx.get('agents') : null) ?? ctx.agents;
        if (!agents) {
          throw new Error('发不出用户消息：agents 服务不可用 | cannot send message');
        }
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
          handle = await agents.resume({ resumeSessionId: sessionId });
          const cold = handle?.agent;
          if (!cold || typeof cold.followup !== 'function') {
            throw new Error('发不出用户消息：agents.resume 未返回可用 agent | cannot send message');
          }
          cold.followup(userMessage(input.text));
        }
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
