// 原生加号的新建会话端点：原生模式不加载 DSH 网页，页面里的 __dshPocketNewSession 钩子不在，
// 所以建会话必须走插件侧。这里直接调宿主的 sessionController.create，
// 与客户端 uiWorkspace.startSession 最终走的是同一个宿主动作；只有这一处新建会话。
// 鉴权由 proxy 统一 authCheck 完成，handler 不再判 PIN。
//
// App 新建的会话默认开启智能体团队（宿主 dsh-agent-team）。开关失败不影响建会话：
// 宿主没装团队服务、或会话还没挂出 Agent，都只是少一个能力，不是这次新建失败。

import { isValidId } from './id-validator.mjs';
import { enableTeamForSession } from './native/team.mjs';
import { serviceOf } from './native/service.mjs';
import { sendJson } from './http-json.mjs';

/** 建会话端点路径（本地短路，App 用 ?token=<PIN> 或 cookie 访问）。 */
export const NEW_SESSION_PATH = '/__dsh-pocket/native/new-session';

/** POST 只收 workspaceId，给足余量即可。 */
export const MAX_BODY_BYTES = 8 * 1024;

/** 工作区 id 是宿主生成的标识，只允许可见字符，挡住换行与控制字符。 */
export function validWorkspaceId(value) {
  return isValidId(value);
}

/** Agent preset 是宿主的模式 id；非空时只允许可见字符，挡住换行与控制字符。 */
export function validAgentPreset(value) {
  return isValidId(value);
}

/**
 * 建会话 handler。
 * @param {object} opts
 * @param {object} opts.ctx          插件上下文，按需解析 sessionController
 * @param {() => void} [opts.touch]  建完后让会话中枢重算，抽屉才拿得到新行
 * @param {{warn?:(msg:string)=>void}} [opts.log]
 * @param {(sessionId:string)=>Promise<unknown>} [opts.enableTeam]
 *        建完后默认开启团队；默认走 lib/native/team.mjs。测试可注入替身。
 * @param {(workspaceId:string)=>Promise<string>} [opts.workspaceTitleOf]
 *        工作区显示名，随回包交给外壳画总结条左侧与抽屉乐观行。取不到回空串。
 */
export function createNewSessionHandler({ ctx, touch = () => {}, log = null, enableTeam = null, workspaceTitleOf = null }) {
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
    const rawPreset = input?.agentPreset;
    const hasPreset = rawPreset !== undefined && rawPreset !== null && rawPreset !== '';
    const agentPreset = hasPreset && typeof rawPreset === 'string' ? rawPreset.trim() : '';
    if (hasPreset && !validAgentPreset(agentPreset)) {
      sendJson(res, 400, { ok: false, error: 'invalid-agent-preset' });
      return;
    }
    const controller = serviceOf(ctx)('sessionController');
    if (!controller || typeof controller.create !== 'function') {
      sendJson(res, 503, { ok: false, error: 'controller-unavailable' });
      return;
    }
    let created;
    try {
      created = await controller.create({ workspaceId, ...(agentPreset ? { agentPreset } : {}) });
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
    touch();
    // 默认开启团队：失败只记日志，会话照常算建成。
    try {
      await (enableTeam ?? ((id) => enableTeamForSession(ctx, id, log)))(sessionId);
    } catch (err) {
      log?.warn?.(`dsh-pocket: 新会话默认开启智能体团队失败 | team default failed：${err?.message ?? err}`);
    }
    let workspaceTitle = '';
    try {
      const value = await workspaceTitleOf?.(workspaceId);
      if (typeof value === 'string') workspaceTitle = value.trim();
    } catch { /* 标题取不到不影响建会话，外壳用路径末段兜底 */ }
    sendJson(res, 200, { ok: true, sessionId, workspaceTitle });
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
