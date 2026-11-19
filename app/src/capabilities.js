// AG-UI 能力端点的前端封装：模型列表/切换、命令列表/执行、提问卡/回答。
// 复用 ipc-fetch 造的 fetch（Rust pocket_fetch_stream 桥转发 POST /__dsh-pocket/agui/*），
// 端点回一段 SSE（AGUI_CAP_RESULT 事件的 data 行是 JSON），这里解析成 Promise<result>。

export const AGUI_CAP_PATH = '/__dsh-pocket/agui/capabilities';
const CAP_URL = `http://localhost${AGUI_CAP_PATH}`;

/** 解析能力端点的 SSE 响应：找 AGUI_CAP_RESULT 事件的 data 行，JSON.parse。 */
export function parseCapabilityResult(sse) {
  const text = String(sse ?? '');
  for (const block of text.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/);
    const isResult = lines.some((l) => l.trim() === `event: AGUI_CAP_RESULT`);
    if (!isResult) continue;
    const data = lines
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data) continue;
    try { return JSON.parse(data); } catch { return { ok: false, error: { code: 'parse-error', message: '能力结果解析失败' } }; }
  }
  return { ok: false, error: { code: 'no-result', message: '能力端点未返回结果' } };
}

/**
 * 造能力客户端。
 * @param {(url:string, init:object)=>Promise<Response>} ipcFetch 注入的 fetch。
 * @param {{machineId:string, sessionId:()=>string, log?:(level:string,msg:string)=>void}} ctx
 */
export function createCapabilities(ipcFetch, { sessionId, log } = {}) {
  const emit = typeof log === 'function' ? log : () => {};
  const call = async (action, extra = {}) => {
    const sid = typeof sessionId === 'function' ? sessionId() : sessionId;
    const body = { action, sessionId: sid, ...extra };
    try {
      const res = await ipcFetch(CAP_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const result = parseCapabilityResult(await res.text());
      if (!result.ok) emit('warn', `capability ${action} 失败：${result.error?.message ?? '?'}`);
      return result;
    } catch (err) {
      emit('error', `capability ${action} 异常：${err?.message ?? err}`);
      return { ok: false, error: { code: 'exception', message: String(err?.message ?? err) } };
    }
  };

  return {
    listModels: () => call('models.list'),
    selectModel: (provider, model, reasoningEffort) => call('models.select', {
      provider, model, ...(reasoningEffort ? { reasoningEffort } : {}),
    }),
    listCommands: () => call('commands.list'),
    executeCommand: (line) => call('commands.execute', { line }),
    listCards: () => call('question.cards'),
    answerQuestion: (rpcId, answer) => call('question.answer', { rpcId, answer }),
  };
}
