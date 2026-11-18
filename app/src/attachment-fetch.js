// 附件注入 fetch：把用户在工具栏选的图片/文件作为 content-part 塞进 AG-UI run 请求，
// 让后端 contentPartsOf 透传给宿主 session.prompt（只收内联 base64）。
// 只作用于 run 请求（有 messages、非 historyOnly），不影响历史分页与能力端点。
import { AGUI_RUN_PATH } from './chat-config.js';

/**
 * 往 run 请求体的最后一个 user 消息 content 追加附件 parts。
 * 纯函数，便于 node:test 直测。body/pending 都不原地修改。
 * @param {object} body 已解析的请求体。
 * @param {object[]} pending [{type:'image'|'file',mediaType,data(base64),name}]。
 * @returns {object} 新请求体。
 */
export function injectAttachments(body, pending) {
  if (!Array.isArray(pending) || pending.length === 0) return body;
  if (body?.historyOnly === true) return body;
  const messages = Array.isArray(body?.messages) ? body.messages : null;
  if (!messages) return body;
  // 找最后一个 user 消息。
  let idx = -1;
  for (let i = 0; i < messages.length; i += 1) if (messages[i]?.role === 'user') idx = i;
  if (idx < 0) return body;

  const parts = [];
  for (const p of pending) {
    if (p?.type === 'image' && typeof p.data === 'string' && p.data) {
      parts.push({
        type: 'image',
        mediaType: typeof p.mediaType === 'string' && p.mediaType ? p.mediaType : 'image/png',
        data: p.data,
        ...(p.name ? { name: p.name } : {}),
      });
    } else if (p?.type === 'file' && typeof p.data === 'string' && p.data) {
      // 文件以 text part 描述（宿主 prompt 目前只认 text/image）；带文件名与 mediaType 便于排障。
      parts.push({ type: 'text', text: `[附件 ${p.name || 'file'} (${p.mediaType || 'application/octet-stream'})]\n${p.data}` });
    }
  }
  if (parts.length === 0) return body;

  const nextMessages = messages.slice();
  const user = nextMessages[idx];
  const content = typeof user.content === 'string'
    ? [{ type: 'text', text: user.content }, ...parts]
    : [...(Array.isArray(user.content) ? user.content : []), ...parts];
  nextMessages[idx] = { ...user, content };
  return { ...body, messages: nextMessages };
}

/**
 * 包裹 ipcFetch：run 请求注入 pending 附件，发出后清 pending（一次性消费）。
 * @param {Function} ipcFetch 底层 fetch。
 * @param {() => object[]} getPending 读待发附件。
 * @param {() => void} [clearPending] 请求发出后清空待发附件。
 */
export function createAttachmentFetch(ipcFetch, getPending, clearPending) {
  return async function attachmentFetch(url, init = {}) {
    let body = init.body;
    const isRun = String(url).includes(AGUI_RUN_PATH) && typeof body === 'string';
    // historyOnly 也走 run URL，但不是发消息，不能注入/清空附件。
    let isHistory = false;
    if (isRun) {
      try {
        const parsed = JSON.parse(body);
        isHistory = parsed?.historyOnly === true;
        const pending = typeof getPending === 'function' ? getPending() : [];
        body = JSON.stringify(injectAttachments(parsed, pending));
      } catch { /* body 不是 JSON（比如超限）就原样发 */ }
    }
    const res = await ipcFetch(url, { ...init, body });
    // 请求已发出（ipcFetch 立即返回流式 Response），清掉待发附件，避免下次重发。
    // 历史分页请求不算发消息，不清。
    if (isRun && !isHistory && typeof clearPending === 'function') {
      try { clearPending(); } catch { /* 忽略 */ }
    }
    return res;
  };
}
