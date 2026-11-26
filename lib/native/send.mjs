// 原生发消息端点：Kotlin 原生聊天页取代 WebView 里的 React chat.jsx 后，
// 用这个本地端点代替 AG-UI run。只服务 Android 原生模式；桌面端与网页模式不消费。

import { randomUUID } from 'node:crypto';
import { gatewayOf, serviceOf, unwrapEnvelope } from './service.mjs';
import { NATIVE_IMAGE_BASE64_MAX } from '../protocol-constants.mjs';

/** 原生发消息路径（本地短路，鉴权由 proxy 统一层负责）。 */
export const NATIVE_SEND_PATH = '/__dsh-pocket/native/send';

/** 单张图片 base64 字符上限（约 3 MB 原始字节）：超过就回 413，不在服务端悄悄截断。 */
export const MAX_IMAGE_BASE64_CHARS = NATIVE_IMAGE_BASE64_MAX;

/** 单条消息最多几张图：超过回 400，避免一次塞爆宿主 prompt。 */
export const MAX_IMAGES = 4;

/**
 * 客户端分配的 requestId 形状。宿主会把它写成 user/message 的 source.rpcId，
 * Kotlin 据此认领自己刚乐观上屏的那条，所以必须逐字透传。
 */
export const REQUEST_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * 请求体上限：从「最多张数 × 单图上限」推导，再给信封留 1 MiB 余量。
 * 不能写死 12 MiB：3 张满额 4 MiB 图加信封就超 12 MiB，字节检查会先于单图/张数校验触发，
 * 把合法输入误挡成 body-too-large。派生自同一份限额，限额变动不会再让这里漂移。
 */
export const MAX_BODY_BYTES = MAX_IMAGES * MAX_IMAGE_BASE64_CHARS + 1024 * 1024;

function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

/**
 * 把一个原生端上传的附件归一成宿主 image part（或 null=丢弃）。
 * 原生端给的是 {type:'image', data:<base64|dataURL>, mediaType?, name?}。
 * 宿主 session.prompt 只认内联 base64 的 image part，
 * 所以这里必须剥掉 data URL 前缀把裸 base64 交出去，绝不下发引用。
 * @param {any} part 原生端 part。
 * @param {{tooLarge: boolean}} overflow 超限标记，由调用方决定回 413 还是 400。
 * @returns {object|null} 宿主 content part。
 */
function normalizeImagePart(part, overflow) {
  if (!part || typeof part !== 'object' || part.type !== 'image') return null;
  let data = typeof part.data === 'string' ? part.data.trim() : '';
  let mediaType = typeof part.mediaType === 'string' && part.mediaType ? part.mediaType : '';
  if (!data) return null;
  // data URL：data:image/png;base64,XXXX。前缀里带 mediaType 时优先用它。
  if (data.startsWith('data:')) {
    const comma = data.indexOf(',');
    if (comma < 0) return null;
    const meta = data.slice(5, comma);
    data = data.slice(comma + 1).trim();
    const semi = meta.indexOf(';');
    const mime = (semi >= 0 ? meta.slice(0, semi) : meta).trim();
    if (mime) mediaType = mime;
    if (!data) return null;
  }
  if (data.length > MAX_IMAGE_BASE64_CHARS) {
    overflow.tooLarge = true;
    return null;
  }
  const name = typeof part.name === 'string' && part.name.trim() ? part.name.trim().slice(0, 200) : '';
  return {
    type: 'image',
    mediaType: mediaType || 'image/png',
    data,
    ...(name ? { name } : {}),
  };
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

    // 附件：原生端可以只发图不带文字（截图提问的常见形态），所以校验看「文字或图」。
    const overflow = { tooLarge: false };
    const rawParts = Array.isArray(input?.parts) ? input.parts : [];
    const images = rawParts.map((part) => normalizeImagePart(part, overflow)).filter(Boolean);
    if (overflow.tooLarge) {
      sendJson(res, 413, { ok: false, error: `单张图片不能超过 ${Math.floor(MAX_IMAGE_BASE64_CHARS / 1024 / 1024)} MB（base64）` });
      return;
    }
    if (images.length > MAX_IMAGES) {
      sendJson(res, 400, { ok: false, error: `一条消息最多 ${MAX_IMAGES} 张图片` });
      return;
    }
    if (!sessionId || (!rawText.trim() && images.length === 0)) {
      sendJson(res, 400, { ok: false, error: 'sessionId 必须非空，text 与图片至少要有一个' });
      return;
    }
    // 客户端 id 是精确去重的凭据：非法值直接拒，绝不换成自造 id 悄悄放行，
    // 否则 Kotlin 画的乐观气泡永远等不到认领，服务端那条会被当成外部消息再画一次。
    const suppliedId = input?.requestId;
    if (suppliedId !== undefined && (typeof suppliedId !== 'string' || !REQUEST_ID_RE.test(suppliedId))) {
      sendJson(res, 400, { ok: false, error: 'requestId 必须是 1 至 128 位可见字符' });
      return;
    }
    const rpcId = suppliedId || `native-send-${randomUUID()}`;

    // 宿主有两代调用口：0.1.x 有 apiProxy，0.2.x 只剩 typertGateway。
    // 只认 apiProxy 时桌面宿主恒 503 prompt-unavailable（真机实测），所以要按代回退。
    const apiProxy = svc('apiProxy');
    const prompt = apiProxy?.sessions?.prompt;
    const gateway = gatewayOf(ctx);

    // 图片在前、文字在后：与网页版附件气泡的阅读顺序一致，宿主也按此顺序落历史。
    // 纯文本同样走 content-part 数组：宿主 session.prompt 只认这种形状。
    const content = [...images];
    if (rawText.trim()) content.push({ type: 'text', text: rawText });
    try {
      if (typeof prompt === 'function') {
        // signal 必须显式传：宿主内部直接读 signal.aborted，不传就抛。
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
      sendJson(res, 200, { ok: true, requestId: rpcId });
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