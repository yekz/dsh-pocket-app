// 原生加号的新建会话端点：原生模式不加载 DSH 网页，页面里的 __dshPocketNewSession 钩子不在，
// 所以建会话必须走插件侧。这里直接调宿主的 sessionController.create，
// 与客户端 uiWorkspace.startSession 最终走的是同一个宿主动作；只有这一处新建会话。
// 鉴权由 proxy 统一 authCheck 完成，handler 不再判 PIN。

/** 建会话端点路径（本地短路，App 用 ?token=<PIN> 或 cookie 访问）。 */
export const NEW_SESSION_PATH = '/__dsh-pocket/native/new-session';

/** POST 只收 workspaceId，给足余量即可。 */
export const MAX_BODY_BYTES = 8 * 1024;

/** 工作区 id 是宿主生成的标识，只允许可见字符，挡住换行与控制字符。 */
export function validWorkspaceId(value) {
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

/**
 * 建会话 handler。
 * @param {object} opts
 * @param {object} opts.ctx          插件上下文，按需解析 sessionController
 * @param {() => void} [opts.touch]  建完后让会话中枢重算，抽屉才拿得到新行
 * @param {{warn?:(msg:string)=>void}} [opts.log]
 * @param {(sessionId:string)=>Promise<object|null>} [opts.applyLastModel]  建完后沿用上次选中的模型
 */
export function createNewSessionHandler({ ctx, touch = () => {}, log = null, applyLastModel = null }) {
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
    const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : '';
    if (!validWorkspaceId(workspaceId)) {
      sendJson(res, 400, { ok: false, error: 'invalid-workspace-id' });
      return;
    }
    const controller = typeof ctx?.get === 'function' ? ctx.get('sessionController') : null;
    if (!controller || typeof controller.create !== 'function') {
      sendJson(res, 503, { ok: false, error: 'controller-unavailable' });
      return;
    }
    let created;
    try {
      created = await controller.create({ workspaceId });
    } catch (err) {
      log?.warn?.(`dsh-pocket: native new session failed | 原生新建会话失败：${err?.message ?? err}`);
      sendJson(res, 502, { ok: false, error: 'create-failed' });
      return;
    }
    const sessionId = created?.sessionId;
    if (typeof sessionId !== 'string' || sessionId.length === 0 || /[\u0000-\u001f\u007f]/.test(sessionId)) {
      log?.warn?.('dsh-pocket: new session returned no id | 宿主没有回新会话 id');
      sendJson(res, 502, { ok: false, error: 'create-failed' });
      return;
    }
    // 新会话沿用上次模型：应用失败只记日志，会话已经建成就照常回 id，抽屉要拿得到这一行。
    try {
      await applyLastModel?.(sessionId);
    } catch (err) {
      log?.warn?.(`dsh-pocket: 新建会话沿用上次模型失败 | ${err?.message ?? err}`);
    }
    touch();
    sendJson(res, 200, { ok: true, sessionId });
  }

  async function handleRequest(req, res) {
    const path = String(req?.url ?? '').split('?')[0];
    if (path !== NEW_SESSION_PATH) {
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
