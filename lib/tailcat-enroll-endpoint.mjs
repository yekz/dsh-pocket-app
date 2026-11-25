// tailcat enroll 的本地短路端点。
//
// 为什么单独开一个端点：Rust 端只有 PIN（`?token=`），而 /dsh-pocket/* RPC 通道挂在
// dsh webServer 上、只认浏览器会话 cookie，Rust 的 POST 必然 401（实测 0.3.137 日志）。
// 本端点挂在插件代理上，与 notify/sessions/live 同处统一 authCheck 之后，认 ?token=<PIN>。
//
// 响应格式刻意用扁平的 {ok, value:{address,port}}（不带 RPC 的 result 外层），
// 与 Rust 端 `.get("value").get("address")` 的读法一致，避免再剥一层。

/** 端点路径（SSOT：proxy 短路与 Rust POST 都引用它）。 */
export const TAILCAT_ENROLL_PATH = '/__dsh-pocket/tailcat-enroll';

import { NODEKEY_RE } from './protocol-constants.mjs';

/** 与 session/RPC 层同形状的 nodekey 校验，挡在助手调用之前。 */

/**
 * @param {{ enroll: (nodekey: string) => Promise<{address:string,port:number}|null> }} options
 */
export function createTailcatEnrollEndpoint({ enroll }) {
  function send(res, code, obj) {
    const body = JSON.stringify(obj);
    try {
      res.writeHead(code, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': Buffer.byteLength(body),
      });
      res.end(body);
    } catch { try { res.destroy(); } catch { /* 忽略 */ } }
  }

  const handleRequest = async (req, res) => {
    if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'method-not-allowed' });

    let raw = '';
    try {
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 4096) return send(res, 413, { ok: false, error: 'body-too-large' });
      }
    } catch { return send(res, 400, { ok: false, error: 'bad-body' }); }

    let body;
    try { body = JSON.parse(raw); } catch { return send(res, 400, { ok: false, error: 'bad-json' }); }
    // Rust 发 {rpcId,method,payload:{nodekey}}；也兼容直接 {nodekey}（联调方便）。
    const nodekey = String(body?.nodekey ?? body?.payload?.nodekey ?? '');
    if (!NODEKEY_RE.test(nodekey)) return send(res, 400, { ok: false, error: 'bad-nodekey' });

    try {
      const result = await enroll(nodekey);
      if (!result?.address) return send(res, 200, { ok: false, error: 'enrollment-unavailable' });
      return send(res, 200, { ok: true, value: { address: result.address, port: result.port } });
    } catch (err) {
      return send(res, 200, { ok: false, error: String(err?.message ?? err) });
    }
  };

  return { handleRequest };
}
