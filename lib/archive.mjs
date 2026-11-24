// 归档端点：安卓原生模式下 DSH 网页不加载，页面里的 __dshPocketArchiveSession 钩子不在，
// 所以归档必须走插件侧。这里直接调宿主的 workspaceRegistry.archiveSession，
// 只有这一处写宿主归档集合；鉴权由 proxy 统一 authCheck 完成，handler 不再判 PIN。

/** 归档端点路径（本地短路，App 用 ?token=<PIN> 或 cookie 访问）。 */
export const ARCHIVE_PATH = '/__dsh-pocket/archive';

/** POST 只收 sessionId，给足余量即可。 */
export const MAX_BODY_BYTES = 8 * 1024;

/** session id 是宿主生成的标识，只允许可见字符，挡住换行与控制字符。 */
export function validSessionId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 200
    && !/[\u0000-\u001f\u007f]/.test(value);
}

function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

function errorCode(error) {
  const raw = error && typeof error === 'object' ? (error.code ?? error.message) : error;
  const text = String(raw ?? 'archive-failed');
  if (/active/i.test(text)) return 'session-active';
  if (/not.?found/i.test(text)) return 'session-not-found';
  return 'archive-failed';
}

/**
 * 建归档 handler。
 * @param {object} opts
 * @param {object} opts.ctx          插件上下文，按需解析 workspaceRegistry
 * @param {() => void} [opts.touch]  写成功后让会话中枢重算并推 SSE
 * @param {{warn?:(msg:string)=>void}} [opts.log]
 */
export function createArchiveHandler({ ctx, touch = () => {}, log = null }) {
  async function handlePost(req, res) {
    const chunks = [];
    let total = 0;
    try {
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > MAX_BODY_BYTES) {
          sendJson(res, 413, { ok: false, error: 'body-too-large' });
          return;
        }
        chunks.push(buf);
      }
    } catch {
      sendJson(res, 400, { ok: false, error: 'invalid-body' });
      return;
    }
    let input;
    try {
      input = JSON.parse(Buffer.concat(chunks, total).toString('utf8') || '{}');
    } catch {
      sendJson(res, 400, { ok: false, error: 'invalid-json' });
      return;
    }
    const sessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : '';
    if (!validSessionId(sessionId)) {
      sendJson(res, 400, { ok: false, error: 'invalid-session-id' });
      return;
    }
    const svc = (name) => (typeof ctx?.get === 'function' ? ctx.get(name) : null) ?? ctx?.[name];
    const registry = svc('workspaceRegistry');
    if (!registry || typeof registry.archiveSession !== 'function') {
      sendJson(res, 503, { ok: false, error: 'registry-unavailable' });
      return;
    }
    try {
      await registry.archiveSession(sessionId, {});
      touch();
      sendJson(res, 200, { ok: true, sessionId });
    } catch (err) {
      log?.warn?.(`dsh-pocket: archive failed | 归档失败：${err?.message ?? err}`);
      const code = errorCode(err);
      sendJson(res, code === 'session-active' ? 409 : 502, { ok: false, error: code });
    }
  }

  async function handleRequest(req, res) {
    const path = String(req?.url ?? '').split('?')[0];
    if (path !== ARCHIVE_PATH) {
      sendJson(res, 404, { ok: false, error: 'not-found' });
      return;
    }
    if (String(req?.method ?? 'GET').toUpperCase() !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
      return;
    }
    await handlePost(req, res);
  }

  return { handleRequest };
}
