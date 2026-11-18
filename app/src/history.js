// 本地聊天页历史回放：从 AG-UI SSE 流里解析 MESSAGES_SNAPSHOT 事件。
// 纯函数，node:test 直接测（浏览器侧只负责把 messages 注入 agent）。

/**
 * 从 SSE 文本里解析 MESSAGES_SNAPSHOT 事件的 messages。
 * 没有快照、非法 JSON、messages 非数组都返回空数组，不抛错。
 * 连续 data 行按 SSE 规范用 \n 连接。
 * @param {string|null} sse AG-UI SSE 响应全文。
 * @returns {object[]} AG-UI Message[]。
 */
export function parseMessagesSnapshot(sse) {
  return parseHistoryPage(sse).messages;
}

/**
 * 从 SSE 文本解析 MESSAGES_SNAPSHOT 的完整分页结果。
 * 新版后端快照带 hasMore/oldestSeq 供上拉加载；旧宿主只有 messages，
 * 此时 hasMore=false/oldestSeq=null（无法分页）。没有快照/非法 JSON 回空结构。
 * @param {string|null} sse AG-UI SSE 响应全文。
 * @returns {{messages:object[],hasMore:boolean,oldestSeq:number|null}}。
 */
export function parseHistoryPage(sse) {
  const blank = { messages: [], hasMore: false, oldestSeq: null };
  if (typeof sse !== 'string' || !sse) return blank;
  const blocks = sse.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const lines = block.split(/\r?\n/);
    const eventLine = lines.find((l) => l.startsWith('event:'));
    const eventType = eventLine ? eventLine.slice(6).trim() : '';
    const dataLines = lines
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''));
    if (!dataLines.length) continue;
    let parsed;
    try { parsed = JSON.parse(dataLines.join('\n')); }
    catch { continue; }
    const type = parsed?.type ?? eventType;
    if (type !== 'MESSAGES_SNAPSHOT') continue;
    return {
      messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      hasMore: parsed.hasMore === true,
      oldestSeq: Number.isSafeInteger(parsed.oldestSeq) ? parsed.oldestSeq : null,
    };
  }
  return blank;
}
