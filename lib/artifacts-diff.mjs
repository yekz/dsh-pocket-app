// 改动文件 diff 代理端点：本地短路，把 sessionId/seq/index 转给宿主
// workspaceChanges.diff，拿到真实 WorkspaceFileDiff 回给预览页渲染。
// 鉴权由 proxy 统一 authCheck 完成；这里只做坐标校验、路径白名单、响应形态与审计。
import path from 'node:path';
import { hunksToUnifiedText } from './native/diff.mjs';

/** diff 代理端点（本地短路，已过 proxy 统一认证）。 */
export const CHANGES_DIFF_PATH = '/__dsh-pocket/changes-diff';

/**
 * @param {object} opts
 * @param {(sessionId:string, seq:number, index:number)=>object|Promise<object|null|undefined>} opts.diff
 *   宿主取 diff 的函数（workspaceChanges.diff），返回 WorkspaceFileDiff 或 null。
 * @param {(abs:string)=>boolean} opts.isAllowed diff.path 是否在工作区白名单内。
 * @param {(req:object)=>boolean} [opts.checkAuth] proxy 层已过统一认证时默认真。
 * @param {object} [opts.log] 日志器；审计只记 basename，不记 token。
 * @returns {(req:object,res:object)=>Promise<void>}
 */
export function createChangesDiffEndpoint({ diff, isAllowed, checkAuth = () => true, log = null }) {
  const send = (res, code, body) => {
    res.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(JSON.stringify(body));
  };
  const audit = (result) => {
    (log?.info ?? log?.log)?.call(log, `dsh-pocket: changes-diff ${result} | 改动 diff ${result}`);
  };

  return async function handleChangesDiff(req, res) {
    if (req.method !== 'GET') return send(res, 405, { error: 'method-not-allowed' });
    if (!checkAuth(req)) {
      audit('unauthorized');
      return send(res, 401, { error: 'unauthorized' });
    }

    let url;
    try { url = new URL(req.url ?? '/', 'http://localhost'); } catch {
      return send(res, 400, { error: 'bad-request' });
    }
    const sessionId = (url.searchParams.get('sessionId') ?? '').trim();
    const seqRaw = url.searchParams.get('seq') ?? '';
    const indexRaw = url.searchParams.get('index') ?? '';
    const seq = /^\d+$/.test(seqRaw) ? Number(seqRaw) : NaN;
    const index = /^\d+$/.test(indexRaw) ? Number(indexRaw) : NaN;
    if (!sessionId || !Number.isSafeInteger(seq) || !Number.isSafeInteger(index)) {
      return send(res, 400, { error: 'invalid-coordinates' });
    }

    let result;
    try { result = await diff(sessionId, seq, index); } catch {
      return send(res, 502, { error: 'diff-failed' });
    }
    if (!result || typeof result !== 'object') {
      return send(res, 404, { error: 'diff-unavailable' });
    }

    // diff 里的 path 同样要过白名单：断线的宿主不该借 diff 端点泄露工作区外路径。
    if (typeof result.path === 'string' && result.path) {
      let abs;
      try { abs = path.resolve(result.path); } catch {
        return send(res, 403, { error: 'forbidden' });
      }
      if (typeof isAllowed !== 'function' || !isAllowed(abs)) {
        audit('forbidden');
        return send(res, 403, { error: 'path-outside-workspace' });
      }
    }

    audit('ok');
    // 原生 DiffRender 吃 unified 文本，WebView 预览吃 hunks；两边共用这份 diff 数据。
    const payload = result.kind === 'text' && Array.isArray(result.hunks)
      ? { ...result, text: hunksToUnifiedText(result.hunks) }
      : result;
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(JSON.stringify(payload));
  };
}
