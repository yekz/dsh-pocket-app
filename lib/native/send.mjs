// 原生发消息端点：Kotlin 原生聊天页取代 WebView 里的 React chat.jsx 后，
// 用这个本地端点代替 AG-UI run。只服务 Android 原生模式；桌面端与网页模式不消费。

import { randomUUID } from 'node:crypto';
import { gatewayOf, serviceOf, unwrapEnvelope } from './service.mjs';

/** 原生发消息路径（本地短路，鉴权由 proxy 统一层负责）。 */
export const NATIVE_SEND_PATH = '/__dsh-pocket/native/send';

/** 请求体上限：拒绝超大 body，避免把整段内容读入内存。 */
const MAX_BODY_BYTES = 1024 * 1024;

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
    return `${error.code || 'prompt-error'}: ${error.message || '发消息失败'}`;
  }
  return String(error || '发消息失败');
}

/**
 * 创建原生发消息 handler。
 * @param {{ctx?:object, log?:object}} [options] ctx 提供 apiProxy；log 只用于排障。
 */
export function createNativeSend({ ctx = null, log = null } = {}) {
  const svc = serviceOf(ctx);
  async function handleRequest(req, res) {
    const path = String(req?.url ?? '').split('?')[0];
    if (path !== NATIVE_SEND_PATH) {
      sendJson(res, 404, { ok: false, error: 'not-found' });
      return;
    }
    if (req?.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
      return;
    }

    // 按字节累积再一次性解码：中文字符的 UTF-8 字节会被 TCP 拆到两个 chunk，
    // 逐 chunk 转字符串会把半个汉字变成 U+FFFD。Buffer.concat 保住跨分片字节边界。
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
    // 空白串按未提供处理：原生端输入框可能只发空格，不能让宿主轴空会话。
    // 校验用 trim，发给宿主的 content 保留原文，不吞掉用户有意输入的首尾空格。
    const sessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : '';
    const rawText = typeof input?.text === 'string' ? input.text : '';
    if (!sessionId || !rawText.trim()) {
      sendJson(res, 400, { ok: false, error: 'sessionId 与 text 必须是非空字符串' });
      return;
    }

    // 宿主有两代调用口：0.1.x 有 apiProxy，0.2.x 只剩 typertGateway。
    // 只认 apiProxy 时桌面宿主恒 503 prompt-unavailable（真机实测），所以要按代回退。
    const apiProxy = svc('apiProxy');
    const prompt = apiProxy?.sessions?.prompt;
    const gateway = gatewayOf(ctx);

    const rpcId = `native-send-${randomUUID()}`;
    // 纯文本也用 content-part 数组，形状与 contentPartsOf 的无 part 分支一致。
    const content = [{ type: 'text', text: rawText }];
    try {
      if (typeof prompt === 'function') {
        // signal 必须显式传：宿主内部直接读 signal.aborted，不传就抛（agui.mjs 同款教训）。
        const resp = await prompt.call(apiProxy.sessions, {
          rpcId,
          method: 'session.prompt',
          // requestId 让宿主把 user 事件的 source.requestId 标成这发，便于幂等认领。
          payload: { sessionId, content, requestId: rpcId },
        }, new AbortController().signal);
        // 回执信封：{result:{ok:true,value}} | {result:{ok:false,error:{code,message}}}。
        if (resp?.result?.ok === false) {
          log?.warn?.(`dsh-pocket: native send rejected | 原生发消息被拒: ${errorText(resp.result.error)}`);
          sendJson(res, 502, { ok: false, error: errorText(resp.result.error) });
          return;
        }
      } else {
        // 网关 wire 名对应 mobile plugin host-bridge endpoints.js 的 'sessions.prompt'：
        // namespace=session、method=prompt，args 必须带一层 request（含 mode 与 requestId）。
        unwrapEnvelope(await gateway('session', 'prompt', {
          request: { sessionId, content, mode: 'queue', requestId: rpcId },
        }));
      }
      sendJson(res, 200, { ok: true });
    } catch (err) {
      log?.warn?.(`dsh-pocket: native send failed | 原生发消息失败: ${err?.message ?? err}`);
      const unavailable = err?.code === 'gateway-unavailable';
      sendJson(res, unavailable ? 503 : 502, {
        ok: false,
        error: unavailable ? 'prompt-unavailable' : String(err?.message ?? err),
      });
    }
  }

  return { handleRequest };
}