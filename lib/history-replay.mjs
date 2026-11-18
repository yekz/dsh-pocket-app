// 历史回放后端映射：DSH observation.events → AG-UI Message[]。
//
// 字段结构由只读调研 DSH 包坐实：消息不在 projections.values，在 observation.events。
// 每条 event 的 type 是 surface 名（user/message、assistant/message），没有 role 字段；
// user 文本在 data.content（content-part 数组），assistant 文本在 data.message.content。
// 只取 append surface（无 surfaceOp 标记也视为 append），排除 replace/compaction 等。

/** 把 content-part 数组或字符串拼成纯文本；非文本 part 忽略。 */
function textOfContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let out = '';
  for (const part of content) {
    if (part?.type === 'text' && typeof part.text === 'string') out += part.text;
  }
  return out;
}

/** 服务按需解析：apply 时宿主未必挂好，抓一次引用会永远是 undefined。 */
function serviceOf(ctx) {
  return (name) => {
    if (typeof ctx?.get === 'function') {
      const got = ctx.get(name);
      if (got) return got;
    }
    return ctx?.[name];
  };
}

/** 空回放结构：分页元数据缺席时的稳定返回，前端据此判定「没有更早消息」。 */
const EMPTY_PAGE = Object.freeze({ messages: [], hasMore: false, oldestSeq: null });

/** 从 history 的事件条目取 event.seq（兼容 record={type:'event',event} 与裸事件）。 */
function eventSeqOf(entry) {
  const event = entry?.event ?? entry;
  return Number.isSafeInteger(event?.seq) ? event.seq : null;
}

/** 从 history 的事件条目取真正的 SessionEvent（record.event 或裸事件）。 */
function entryEvent(entry) {
  return entry?.event ?? entry;
}

/**
 * 造一个 historyOnly 加载器，支持真分页（首屏少加载 + 上拉加载更早）。
 *
 * 首选宿主完整分页链路 apiProxy.sessions.history（mobile plugin 生产路径，
 * lib/mobile/rpc.js:callSessions）：payload={sessionId,maxMessages,beforeSeq?}，
 * 显式传 signal（宿主直接读 signal.aborted），回执信封 {result:{ok,value}}，
 * value={events:record[],hasMore}。首页不带 beforeSeq，上拉带 beforeSeq=oldestSeq。
 * 返回 {messages,hasMore,oldestSeq}，供 AG-UI MESSAGES_SNAPSHOT 回传游标。
 *
 * 旧宿主无 apiProxy.sessions.history 时退回 sessionQuery.observeSession 全量读，
 * hasMore=false（无法分页），保持向后兼容。缺服务 / 坏 sessionId 回空结构不抛错。
 *
 * @param {object} ctx 插件上下文。
 * @returns {(input:{sessionId?:string,maxMessages?:number,beforeSeq?:number})=>Promise<{messages:object[],hasMore:boolean,oldestSeq:number|null}>} loadHistory。
 */
export function createHistoryLoader(ctx) {
  const svc = serviceOf(ctx);
  return async function loadHistory({ sessionId, maxMessages = 20, beforeSeq } = {}) {
    if (!sessionId) return EMPTY_PAGE;

    // 首选：宿主真分页链路。
    const apiProxy = svc('apiProxy');
    const history = apiProxy?.sessions?.history;
    if (typeof history === 'function') {
      try {
        const payload = { sessionId, maxMessages };
        if (beforeSeq !== undefined && beforeSeq !== null) payload.beforeSeq = beforeSeq;
        const resp = await history.call(apiProxy.sessions, {
          rpcId: `agui-history-${sessionId}`,
          method: 'session.history',
          payload,
        }, new AbortController().signal);
        if (resp?.result?.ok === false) return EMPTY_PAGE;
        const value = resp?.result?.value ?? resp;
        const events = Array.isArray(value?.events) ? value.events.map(entryEvent) : [];
        const seqs = (Array.isArray(value?.events) ? value.events : [])
          .map(eventSeqOf)
          .filter((n) => n !== null);
        return {
          messages: eventsToAguiMessages(events),
          hasMore: value?.hasMore === true,
          oldestSeq: seqs.length ? Math.min(...seqs) : null,
        };
      } catch {
        return EMPTY_PAGE;
      }
    }

    // 退回：旧宿主全量读 observeSession.events，无法分页。
    const query = svc('sessionQuery');
    if (typeof query?.observeSession !== 'function') return EMPTY_PAGE;
    let observation;
    try {
      // projectionMode:'none' 只要 events，不建整组投影，最省。
      observation = await query.observeSession(sessionId, { projectionMode: 'none' });
      return {
        messages: eventsToAguiMessages(observation?.events),
        hasMore: false,
        oldestSeq: null,
      };
    } catch {
      return EMPTY_PAGE;
    } finally {
      // 租约必须释放，否则会话被钉在宿主投影缓存（lib/live.mjs 同款教训）。
      try { observation?.[Symbol.dispose]?.(); } catch { /* 已释放 */ }
    }
  };
}

/**
 * 把 DSH 会话的已提交事件映射成 AG-UI Message[]。
 * @param {readonly object[]|null} events observation.events（SessionEvent[]）。
 * @returns {object[]} AG-UI Message[]，每个含 id/role/content/metadata.timestamp。
 */
export function eventsToAguiMessages(events) {
  if (!Array.isArray(events)) return [];
  const out = [];
  for (const event of events) {
    if (!event || typeof event.type !== 'string') continue;
    // 明确非 append 的 surface 事件跳过（replacement / compaction / 删除等）。
    if (event.surfaceOp && event.surfaceOp !== 'append') continue;
    const data = event.data ?? {};
    const time = Number.isFinite(event.time) ? event.time : undefined;
    const withMeta = (msg) => (time === undefined ? msg : { ...msg, metadata: { timestamp: time } });

    if (event.type === 'user/message') {
      // 只有 source.kind === 'user' 才是真人输入；其它 kind 是注入/retry。
      if (data.source?.kind !== 'user') continue;
      const id = typeof data.id === 'string' ? data.id : '';
      if (!id) continue;
      out.push(withMeta({ id, role: 'user', content: textOfContent(data.content) }));
      continue;
    }

    if (event.type === 'assistant/message') {
      const id = typeof data.message?.id === 'string' ? data.message.id : '';
      if (!id) continue;
      // assistant content 真机结构是 ContentBlock[]（{type:'text',text}/{type:'reasoning'}/tool-call），
      // 必须走 textOfContent 拼文本；只认 string 会让正文全变空串（历史流不渲染的真凶）。
      // 纯 toolCalls（无 text 块）仍得空串。
      const content = textOfContent(data.message?.content);
      out.push(withMeta({ id, role: 'assistant', content }));
      continue;
    }
    // 其余 surface（tool/result、system/message 等）不作为对话消息回放。
  }
  return out;
}
