// 原生聊天 SSE 端点：订阅宿主事件 → 逐帧写入本地流，支持 seq / 心跳 / Last-Event-ID 回放。
// 参考 dsh-mobile-plugin 的 events.js 订阅与回放思路；去掉 E2EE / 设备凭据 / 配对。

import { wrapEvent, frameText } from './frames.mjs';

/** 原生聊天 SSE 路径（本地短路，鉴权由 proxy 统一层负责）。 */
export const NATIVE_STREAM_PATH = '/__dsh-pocket/native/stream';

/** 回放会话总上限：历史会话只增不减，封顶后淘汰最老的环。 */
const REPLAY_SESSION_MAX = 64;

/**
 * 创建薄 SSE 中枢。
 * @param {{ctx?:object, heartbeatMs?:number, replayLimit?:number, log?:object}} [options]
 *   ctx 有 on 时自动订阅 session/event 与 agent/assistant-stream；没有时由调用方手动 push。
 */
export function createNativeStream({ ctx = null, heartbeatMs = 15000, replayLimit = 200, log = null } = {}) {
  const clients = new Set();
  // 回放环按会话隔离：一个会话刷帧不能挤掉另一个会话待回放的帧。
  const replay = new Map(); // sessionId -> 帧环
  let seq = 0;
  let stopped = false;
  let heartbeatTimer = null;

  /** 宿主事件 → 帧：seq 唯一，缓冲供断线回放。 */
  function push(session, event) {
    if (stopped) return;
    seq += 1;
    const sessionId = typeof session === 'string' ? session
      : String(session?.id ?? session?.sessionId ?? event?.sessionId ?? '');
    const frame = wrapEvent(event, { sessionId, seq, time: event?.time ?? Date.now() });
    frame.id = seq;
    let ring = replay.get(sessionId);
    if (!ring) {
      ring = [];
      replay.set(sessionId, ring);
      while (replay.size > REPLAY_SESSION_MAX) {
        replay.delete(replay.keys().next().value);
      }
    }
    ring.push(frame);
    if (ring.length > replayLimit) ring.splice(0, ring.length - replayLimit);
    const text = `id: ${seq}\n${frameText(frame)}`;
    for (const res of clients) {
      try { res.write(text); } catch { clients.delete(res); }
    }
  }

  function ensureHeartbeat() {
    if (heartbeatTimer !== null || heartbeatMs <= 0) return;
    heartbeatTimer = setInterval(() => {
      for (const res of clients) {
        try { res.write(': ping\n\n'); } catch { clients.delete(res); }
      }
    }, heartbeatMs);
    heartbeatTimer.unref?.();
  }

  function dropHeartbeat() {
    if (heartbeatTimer === null) return;
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }

  function lastEventIdOf(req) {
    const fromHeader = req?.headers?.['last-event-id'];
    if (fromHeader) {
      const n = Number(Array.isArray(fromHeader) ? fromHeader[0] : fromHeader);
      if (Number.isFinite(n) && n > 0) return Math.floor(n);
    }
    const url = String(req?.url ?? '');
    const match = /[?&]lastEventId=(\d+)/.exec(url);
    return match ? Number(match[1]) : 0;
  }

  function handleRequest(req, res) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    const last = lastEventIdOf(req);
    let sessionId = '';
    try {
      sessionId = new URL(String(req?.url ?? '/'), 'http://localhost').searchParams.get('session') ?? '';
    } catch { /* 坏 URL 按未带会话处理：回放全部会话，保持旧客户端行为 */ }
    const rings = sessionId
      ? (replay.has(sessionId) ? [[sessionId, replay.get(sessionId)]] : [])
      : [...replay];
    // 不带 session 时仍按全局 seq 顺序回放，带 session 时只回放该会话的帧。
    const frames = rings.flatMap(([, ring]) => ring).sort((a, b) => a.id - b.id);
    for (const frame of frames) {
      if (frame.id <= last) continue;
      try { res.write(`id: ${frame.id}\n${frameText(frame)}`); } catch { return; }
    }
    if (stopped) { res.end(); return; }
    clients.add(res);
    ensureHeartbeat();
    const cleanup = () => {
      clients.delete(res);
      if (clients.size === 0) dropHeartbeat();
    };
    req.on?.('close', cleanup);
    req.on?.('error', cleanup);
    res.on?.('error', cleanup);
  }

  let offSession = null;
  let offAgent = null;
  if (typeof ctx?.on === 'function') {
    offSession = ctx.on('session/event', (session, event) => push(session, event));
    offAgent = ctx.on('agent/assistant-stream', ({ agent, frame }) => {
      const sessionId = String(agent?.id ?? agent?.session?.id ?? '');
      push(sessionId, { type: 'agent/assistant-stream', data: frame });
    });
  }

  function stop() {
    stopped = true;
    dropHeartbeat();
    try { offSession?.(); } catch { /* 退订失败不影响收尾 */ }
    try { offAgent?.(); } catch { /* 退订失败不影响收尾 */ }
    for (const res of clients) { try { res.end(); } catch { /* 已断开 */ } }
    clients.clear();
  }

  return { handleRequest, push, stop };
}
