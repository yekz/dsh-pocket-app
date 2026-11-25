// 原生排队消息端点：Android 原生聊天页的「排队消息」坞读写宿主 inbox。
// 队列权威在 DSH 宿主（agent inbox / session queue），本模块只读不缓存，改完由宿主推送状态。
//
// 读：session/state → {running, queue:[{id, placement, content}]}，只取 placement='queued'。
// 图：content 里 type='image' 的块带 attachment ref，逐张走 session/attachment 取 base64。
// 改：session/updateQueue → edit / remove / steer（截图里的编辑、删除、↑ 插话发送）。

import { gatewayOf, unwrapEnvelope } from './service.mjs';
import { NATIVE_IMAGE_BASE64_MAX } from '../protocol-constants.mjs';

/** 原生排队消息路径（本地短路，鉴权由 proxy 统一层负责）。 */
export const NATIVE_QUEUE_PATH = '/__dsh-pocket/native/queue';

/** POST 只收 sessionId / itemId / action，给足余量即可。 */
export const MAX_BODY_BYTES = 16 * 1024;

/** 单张附件 base64 上限：超过就不自己塞进响应，原生端显示占位。 */
export const MAX_IMAGE_BASE64_CHARS = NATIVE_IMAGE_BASE64_MAX;

/** 宿主认可的收敛错误：行已被消费 / 会话已不在跑，按成功处理。 */
const CONVERGED_CODES = new Set(['session/queue-item-not-found', 'session/steer-unavailable']);

/** 宿主认可的四种图片 mediaType；不认识的回落到 png，不让 data URL 拼出非法协议。 */
const IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

function errorText(error) {
  if (error && typeof error === 'object') {
    return error.code ? error.code + ': ' + (error.message || '宿主调用失败') : String(error.message || error);
  }
  return String(error || '宿主调用失败');
}

/** 收敛错误判断（纯函数，便于测试）。 */
export function isConvergedError(error) {
  return Boolean(error && typeof error.code === 'string' && CONVERGED_CODES.has(error.code));
}

/**
 * 一条宿主 queue 项 → 原生坞一行。
 * 图片块先保留 attachment ref，取字节在 handler 里做（纯函数不碰宿主）。
 */
export function normalizeQueueItem(raw) {
  if (!raw || typeof raw.id !== 'string' || !raw.id) return null;
  const content = Array.isArray(raw.content) ? raw.content : [];
  let text = '';
  const images = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      text += block.text;
      continue;
    }
    if (block.type !== 'image' || !block.attachment || typeof block.attachment.attachmentId !== 'string') continue;
    const ref = block.attachment;
    images.push({
      attachmentId: ref.attachmentId,
      mediaType: IMAGE_MEDIA_TYPES.has(ref.mediaType) ? ref.mediaType : 'image/png',
      name: typeof ref.name === 'string' ? ref.name : '',
      dataUrl: null,
      attachment: ref,
    });
  }
  return { id: raw.id, text, images };
}

/**
 * 宿主 passive state → 原生坞可画的最小形状。
 * 只留 queued：steering 是插话进行中的项，context 不是用户消息，都不进坞。
 */
export function foldQueueState(state) {
  const running = state?.running === true;
  const queue = Array.isArray(state?.queue) ? state.queue : [];
  const items = [];
  for (const raw of queue) {
    if (!raw || raw.placement !== 'queued') continue;
    const item = normalizeQueueItem(raw);
    if (item) items.push(item);
  }
  return { running, items };
}

/**
 * 校验并归一一条编辑/删除/插话操作。
 * edit 只支持纯文本，与 DSH 自身 QueueDock 一致（带图的行不能编辑）。
 */
export function normalizeAction(input) {
  if (!input || typeof input !== 'object') return null;
  if (input.kind === 'remove' || input.kind === 'steer') return { kind: input.kind };
  if (input.kind === 'edit' && typeof input.text === 'string' && input.text.trim()) {
    return { kind: 'edit', content: [{ type: 'text', text: input.text }] };
  }
  return null;
}

/** 给 Kotlin 的响应形状：不带内部 attachment ref，只留渲染需要的字段。 */
function wireItem(item) {
  return {
    id: item.id,
    text: item.text,
    images: item.images.map((img) => ({
      attachmentId: img.attachmentId,
      mediaType: img.mediaType,
      name: img.name,
      dataUrl: img.dataUrl,
    })),
  };
}

/**
 * 创建原生排队消息 handler。
 * @param {{ctx?:object, log?:object}} [options] ctx 提供 typertGateway；log 只用于排障。
 */
export function createNativeQueue({ ctx = null, log = null } = {}) {
  const gateway = gatewayOf(ctx);

  /** 读一张附件的字节，拼成 data URL；失败返回 null，由调用方保留占位。 */
  async function imageDataUrl(sessionId, image) {
    try {
      const value = unwrapEnvelope(await gateway('session', 'attachment', {
        request: { sessionId, attachment: image.attachment },
      }));
      const data = typeof value?.data === 'string' ? value.data.trim() : '';
      if (!data || !/^[A-Za-z0-9+/=\s]+$/.test(data) || data.length > MAX_IMAGE_BASE64_CHARS) return null;
      return 'data:' + image.mediaType + ';base64,' + data.replace(/\s+/g, '');
    } catch (err) {
      log?.warn?.('dsh-pocket: native queue image failed | 排队图读取失败: ' + (err?.message ?? err));
      return null;
    }
  }

  /** GET ?sessionId=… → 队列快照（含真缩略图）。 */
  async function handleGet(req, res, url) {
    const sessionId = (url.searchParams.get('sessionId') || '').trim();
    if (!sessionId) {
      sendJson(res, 400, { ok: false, error: 'sessionId 必须非空' });
      return;
    }
    let folded;
    try {
      folded = foldQueueState(unwrapEnvelope(await gateway('session', 'state', { request: { sessionId } })));
    } catch (err) {
      log?.warn?.('dsh-pocket: native queue state failed | 排队状态读取失败: ' + (err?.message ?? err));
      sendJson(res, err?.code === 'gateway-unavailable' ? 503 : 502, { ok: false, error: errorText(err) });
      return;
    }
    // 图逐张取：一张失败只留占位，不拖垮整个坞。
    for (const item of folded.items) {
      for (const image of item.images) {
        const dataUrl = await imageDataUrl(sessionId, image);
        if (dataUrl) image.dataUrl = dataUrl;
      }
    }
    sendJson(res, 200, { ok: true, running: folded.running, items: folded.items.map(wireItem) });
  }

  /** POST {sessionId, itemId, action} → 宿主 session/updateQueue。 */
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
    const itemId = typeof input?.itemId === 'string' ? input.itemId.trim() : '';
    const action = normalizeAction(input?.action);
    if (!sessionId || !itemId || !action) {
      sendJson(res, 400, { ok: false, error: 'sessionId / itemId 必须非空，action 必须是 edit / remove / steer' });
      return;
    }
    try {
      unwrapEnvelope(await gateway('session', 'updateQueue', {
        request: { sessionId, itemId, action },
      }));
      sendJson(res, 200, { ok: true });
    } catch (err) {
      if (isConvergedError(err)) {
        sendJson(res, 200, { ok: true });
        return;
      }
      log?.warn?.('dsh-pocket: native queue update failed | 排队操作失败: ' + (err?.message ?? err));
      sendJson(res, err?.code === 'gateway-unavailable' ? 503 : 502, { ok: false, error: errorText(err) });
    }
  }

  async function handleRequest(req, res) {
    const rawUrl = String(req?.url ?? '');
    const path = rawUrl.split('?')[0];
    if (path !== NATIVE_QUEUE_PATH) {
      sendJson(res, 404, { ok: false, error: 'not-found' });
      return;
    }
    if (req?.method === 'GET') {
      await handleGet(req, res, new URL(rawUrl, 'http://127.0.0.1'));
      return;
    }
    if (req?.method === 'POST') {
      // LineRelay 在无 cookie 时给每个请求补 ?token=，只比 pathname 才不会误判 404。
      // 与 native/send、native/cancel 同口径；sessionId 仍在 body，不进 URL。
      await handlePost(req, res);
      return;
    }
    sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
  }

  return { handleRequest };
}
