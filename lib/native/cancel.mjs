// 原生停止生成端点：Kotlin 原生聊天页的停止键需要一条独立通道。
//
// 网页模式的停止走 ipc-fetch 的 ReadableStream.cancel（app/src/ipc-fetch.js），
// 原生侧没有那条流，所以单开这个本地端点，内部转宿主 session.cancel。
// 只服务 Android 原生模式；桌面端与网页模式不消费。

import { randomUUID } from 'node:crypto';
import { gatewayOf, serviceOf, unwrapEnvelope } from './service.mjs';

/** 原生停止生成路径（本地短路，鉴权由 proxy 统一层负责）。 */
export const NATIVE_CANCEL_PATH = '/__dsh-pocket/native/cancel';

/** 请求体上限：这里只收一个 sessionId，给足余量即可。 */
const MAX_BODY_BYTES = 64 * 1024;

function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

/** 把宿主回执信封里的 error 摊平成可读字符串，兼容 {code,message} 与裸字符串。 */
function errorText(error) {
  if (error && typeof error === 'object') {
    return `${error.code || 'cancel-error'}: ${error.message || '停止失败'}`;
  }
  return String(error || '停止失败');
}

/**
 * 创建原生停止生成 handler。
 * @param {{ctx?:object, log?:object}} [options] ctx 提供 apiProxy；log 只用于排障。
 */
export function createNativeCancel({ ctx = null, log = null } = {}) {
  const svc = serviceOf(ctx);
  async function handleRequest(req, res) {
    const path = String(req?.url ?? '').split('?')[0];
    if (path !== NATIVE_CANCEL_PATH) {
      sendJson(res, 404, { ok: false, error: 'not-found' });
      return;
    }
    if (req?.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
      return;
    }

    // 按字节累积再一次性解码：中文字符的 UTF-8 字节会被 TCP 拆到两个 chunk，
    // 逐 chunk 转字符串会把半个汉字变成 U+FFFD（与 send.mjs 同一教训）。
    const chunks = [];
    let totalBytes = 0;
    try {
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > MAX_BODY_BYTES) {
          sendJson(res, 413, { ok: false, error: 'body-too-large' });
          return;
        }
        chunks.push(buf);
      }
    } catch {
      sendJson(res, 400, { ok: false, error: 'invalid-body' });
      return;
    }
    const raw = Buffer.concat(chunks, totalBytes).toString('utf8');

    let input = null;
    try {
      input = raw ? JSON.parse(raw) : {};
    } catch {
      sendJson(res, 400, { ok: false, error: 'invalid-json' });
      return;
    }
    const sessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : '';
    if (!sessionId) {
      sendJson(res, 400, { ok: false, error: 'sessionId 必须是非空字符串' });
      return;
    }

    // 与 send 同款两代调用口：0.1.x 的 apiProxy、0.2.x 的 typertGateway。
    const apiProxy = svc('apiProxy');
    const cancel = apiProxy?.sessions?.cancel;
    const gateway = gatewayOf(ctx);

    const rpcId = `native-cancel-${randomUUID()}`;
    try {
      if (typeof cancel === 'function') {
        // signal 必须显式传：宿主内部直接读 signal.aborted，不传就抛（send.mjs 同款教训）。
        // payload 形状由兼容桥翻译成宿主的 { request: { sessionId } }，这里只给业务字段。
        const resp = await cancel.call(apiProxy.sessions, {
          rpcId,
          method: 'session.cancel',
          payload: { sessionId },
        }, new AbortController().signal);
        // 回执信封：{result:{ok:true,value}} | {result:{ok:false,error:{code,message}}}。
        if (resp?.result?.ok === false) {
          log?.warn?.(`dsh-pocket: native cancel rejected | 原生停止被拒: ${errorText(resp.result.error)}`);
          sendJson(res, 502, { ok: false, error: errorText(resp.result.error) });
          return;
        }
      } else {
        // 网关 wire 名 'sessions.cancel' → namespace=session、method=cancel，args 带一层 request。
        unwrapEnvelope(await gateway('session', 'cancel', { request: { sessionId } }));
      }
      sendJson(res, 200, { ok: true });
    } catch (err) {
      log?.warn?.(`dsh-pocket: native cancel failed | 原生停止失败: ${err?.message ?? err}`);
      const unavailable = err?.code === 'gateway-unavailable';
      sendJson(res, unavailable ? 503 : 502, {
        ok: false,
        error: unavailable ? 'cancel-unavailable' : String(err?.message ?? err),
      });
    }
  }

  return { handleRequest };
}