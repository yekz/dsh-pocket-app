// 原生会话图片字节端点：会话图片条只从 history 拿到 attachment 引用，
// 字节按引用现取，避免一次历史请求把几十张原图搬进回环。
// 宿主 wire 与排队坞一致：session/attachment，args 必须是 {request:{sessionId, attachment}}。

import { gatewayOf, unwrapEnvelope } from './service.mjs';
import { NATIVE_IMAGE_BASE64_MAX } from '../protocol-constants.mjs';

/** 原生图片字节路径（本地短路，鉴权由 proxy 统一层负责）。 */
export const NATIVE_ATTACHMENT_PATH = '/__dsh-pocket/native/attachment';

/** POST body 只有 sessionId 与一个附件引用，给足余量即可。 */
export const MAX_BODY_BYTES = 16 * 1024;

/** 单张附件 base64 上限：与 native/send、native/queue 同一口径。 */
export const MAX_IMAGE_BASE64_CHARS = NATIVE_IMAGE_BASE64_MAX;

/** 宿主认可的 mediaType；不认识的回 png，不让 data URL 拼出非法协议。 */
export const IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

/** 合法 base64 才拼 data URL；解码失败与超限返回 null，UI 留占位。 */
export function attachmentDataUrl(data, mediaType) {
  if (typeof data !== 'string') return null;
  const value = data.trim();
  if (!value || !/^[A-Za-z0-9+/=\s]+$/.test(value) || value.length > MAX_IMAGE_BASE64_CHARS) return null;
  const type = IMAGE_MEDIA_TYPES.has(mediaType) ? mediaType : 'image/png';
  return 'data:' + type + ';base64,' + value.replace(/\s+/g, '');
}

/**
 * 创建原生图片字节 handler。
 * @param {{ctx?:object, log?:object}} [options] ctx 提供 typertGateway；log 只用于排障。
 */
export function createNativeAttachment({ ctx = null, log = null } = {}) {
  const gateway = gatewayOf(ctx);

  async function handlePost(req, res) {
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
    let input;
    try {
      input = JSON.parse(Buffer.concat(chunks, totalBytes).toString('utf8') || '{}');
    } catch {
      sendJson(res, 400, { ok: false, error: 'invalid-json' });
      return;
    }
    const sessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : '';
    const attachment = input?.attachment;
    const attachmentId = attachment && typeof attachment.attachmentId === 'string'
      ? attachment.attachmentId.trim() : '';
    if (!sessionId || !attachmentId) {
      sendJson(res, 400, { ok: false, error: 'sessionId 与 attachmentId 必须非空' });
      return;
    }
    let dataUrl = null;
    try {
      const value = unwrapEnvelope(await gateway('session', 'attachment', {
        request: { sessionId, attachment },
      }));
      dataUrl = attachmentDataUrl(value?.data, attachment?.mediaType);
    } catch (err) {
      // 一张图失败只留占位，图片条其余部分照常可用。
      log?.warn?.('dsh-pocket: native attachment failed | 会话图片读取失败: ' + (err?.message ?? err));
    }
    sendJson(res, 200, { ok: true, dataUrl });
  }

  async function handleRequest(req, res) {
    const rawUrl = String(req?.url ?? '');
    const path = rawUrl.split('?')[0];
    // LineRelay 会给无 cookie 的请求补 ?token=，只比 pathname。
    if (path !== NATIVE_ATTACHMENT_PATH) {
      sendJson(res, 404, { ok: false, error: 'not-found' });
      return;
    }
    if (req?.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
      return;
    }
    await handlePost(req, res);
  }

  return { handleRequest };
}
