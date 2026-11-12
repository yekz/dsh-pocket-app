// 自建中转 · Mac 侧客户端。
//
// 职责：主动出站连 `wss://<自建域名>/_relay/connect`，注册后把中转推来的
// HTTP/WS 流量转给本机 pocket 代理（127.0.0.1:<proxyPort>）。**只搬字节**，
// 不参与认证：PIN、cookie、Host→loopback 改写、polyfill 注入全部仍由 lib/proxy.mjs 完成。
//
// 安全要点（见 docs/自建中转-安全审计.md）：
//   F1 → 交给上游的 Host 一律取配置域名，客户端自带 Host 丢弃
//   F2 → cf-connecting-ip 由 relay 的 X-Real-IP 派生
//   F6 → 逐跳头/走私头过滤在 lib/relay-headers.mjs
//   F8 → 单流与整条隧道都有未发字节上限，超限断流而不是无限堆积
//   F11 → wss 默认严格校验证书，不提供关闭开关

import http from 'node:http';
import { WebSocket } from 'ws';

import {
  MAX_FRAME_BYTES,
  TYPE,
  createFrameDecoder,
  encodeFrame,
  jsonFrame,
  parseJson,
  truncateUtf8,
} from './relay-protocol.mjs';
import { buildDownstreamHeaders, buildUpstreamHeaders, isSafePath } from './relay-headers.mjs';

/** 心跳间隔：每 15s 发 ping。 */
const HEARTBEAT_INTERVAL_MS = 15_000;
/** 超过 45s 没收到任何帧 → 判定隧道已死，主动重连。 */
const PONG_TIMEOUT_MS = 45_000;
/** 响应分块大小。 */
const HTTP_RESPONSE_CHUNK_BYTES = 256 * 1024;
/** 单条未发出响应的上限（超过即断流）。 */
const MAX_HTTP_RESPONSE_PENDING_BYTES = 8 * 1024 * 1024;
/** 整条隧道未发出字节上限。 */
const MAX_TUNNEL_BUFFERED_BYTES = 16 * 1024 * 1024;
/** 排空定时器：25ms 一次。 */
const PUMP_INTERVAL_MS = 25;
/** 上游响应头超时。 */
const UPSTREAM_HEADER_TIMEOUT_MS = 30_000;
/** 同时进行的 HTTP 流上限。 */
const MAX_CONCURRENT_HTTP = 64;
/** 重连退避上限。 */
const MAX_BACKOFF_MS = 30_000;
/** 1008 密钥不对、1012 被同实例的新连接顶替：这两个都别重连。 */
const CLOSE_REPLACED = 1012;

/**
 * 默认限流的路径（按子串匹配）。
 *
 * ego 浏览器的实时流是公网链路上最耗带宽的一条：实测单分钟 27–41MB
 * （约 450–700KB/s），而 ECS 出网实测上限只有约 333KB/s，它一开就把
 * 整个公网访问压在带宽顶上。
 *
 * 注意这条限流只在**自建中转**（self 模式）里生效：走局域网时手机直连
 * 电脑上的 pocket 代理，字节根本不经过 relay-client，所以内网天然不限速。
 */
const DEFAULT_THROTTLE_PATHS = ['/api/ego/stream'];
/**
 * 默认限速：公网（WAN）下把 ego 压到 64KB/s ≈ 0.5Mbps。
 *
 * 手机上看 ego 实时画面本来就是「知道它在干什么」的程度，不需要流畅；
 * 压到出网（2.7Mbps）的五分之一，公网浏览页面/对话就不会被它挤占。
 * 想放宽：`RELAY_THROTTLE_BPS=131072`（≈出网一半），设 0 表示不限。
 */
const DEFAULT_THROTTLE_BPS = 64 * 1024;

/** 读 env 覆盖（RELAY_THROTTLE_BPS=0 表示不限；RELAY_THROTTLE_PATHS 用逗号分隔）。 */
function throttleConfig(opts = {}) {
  const fromEnvPaths = process.env.RELAY_THROTTLE_PATHS;
  const paths = opts.throttlePaths
    ?? (typeof fromEnvPaths === 'string'
      ? fromEnvPaths.split(',').map((p) => p.trim()).filter(Boolean)
      : DEFAULT_THROTTLE_PATHS);
  const rawBps = opts.throttleBps ?? process.env.RELAY_THROTTLE_BPS;
  const bps = rawBps === undefined || rawBps === null || rawBps === '' ? DEFAULT_THROTTLE_BPS : Number(rawBps);
  return { paths, bps: Number.isFinite(bps) && bps > 0 ? Math.floor(bps) : 0 };
}

/** 从 relayUrl 取主机名（用于给上游填 Host；失败返回空串）。 */
export function hostFromRelayUrl(url) {
  try {
    return new URL(String(url)).hostname;
  } catch {
    return '';
  }
}

/**
 * 从 ws 握手失败的错误里取 HTTP 状态码。
 *
 * `ws` 在升级被拒时报 `Unexpected server response: 401`，状态码只在文案里；
 * 中转需要它来把 401 原样回给浏览器（口令失效就别再无限重试）。
 *
 * @param {unknown} err
 * @returns {number} 状态码；取不到返回 0
 */
export function statusOfUpgradeError(err) {
  const explicit = Number(err?.status ?? err?.statusCode);
  if (Number.isInteger(explicit) && explicit >= 400 && explicit <= 599) return explicit;
  const m = /Unexpected server response: (\d{3})/.exec(String(err?.message ?? ''));
  return m ? Number(m[1]) : 0;
}

/**
 * 启动自建中转隧道（契约与 startQuickTunnel/startNamedTunnel 一致）。
 *
 * @param {object} opts
 * @param {string} opts.url        隧道地址，如 wss://dsh-pocket.chonghuo.vip/_relay/connect
 * @param {string} opts.secret     注册密钥（≥32 字符，服务端同值）
 * @param {string} opts.instanceId 实例 id（缺省由调用方生成）
 * @param {number} opts.port       本机 pocket 代理端口
 * @param {string} [opts.hostname] 显式指定上游 Host；缺省沿用中转侧重建好的 Host（推荐）
 * @param {AbortSignal} [opts.signal]
 * @param {(phase: string) => void} [opts.onPhase]
 * @param {object} [opts.log]      期望有 info/warn/error（可缺）
 * @returns {Promise<{url: string, kill: () => void, onExit: (cb: (code: number) => void) => () => void}>}
 */
export async function startRelayTunnel({
  url,
  secret,
  instanceId,
  name = 'dsh-pocket',
  port,
  hostname,
  signal,
  onPhase = () => {},
  log = null,
  throttlePaths,
  throttleBps,
} = {}) {
  if (!url) throw new Error('自建中转未配置地址 | relay URL is not configured');
  if (!secret || String(secret).length < 32) {
    throw new Error('自建中转密钥至少 32 字符 | relay secret must be at least 32 characters');
  }
  if (!Number.isInteger(port) || port <= 0) throw new Error('自建中转缺少本机代理端口 | relay needs the local proxy port');
  // 正常情况下不指定 hostname：Host 由中转侧权威重建后原样带过来（审计 F1 的唯一权威源）。
  // 只有在没有中转、直接本机联调时才用 hostname 显式兜底。
  const publicHost = String(hostname || '').trim();
  if (!/^wss?:\/\//i.test(url)) throw new Error('自建中转地址无效 | invalid relay URL');

  const logInfo = (...args) => (log?.info ?? log?.log)?.call(log, ...args);
  const logWarn = (...args) => log?.warn?.call(log, ...args);
  /** 限流配置：命中 paths 的响应按 bps 排队发送（bps=0 表示不限）。 */
  const throttle = throttleConfig({ throttlePaths, throttleBps });
  if (throttle.bps > 0) {
    const pathsText = throttle.paths.join(',');
    const bpsText = Math.round(throttle.bps / 1024);
    // 不用 printf 占位符：上层的 log 是普通函数，占位符不会被打出来
    logInfo?.(`dsh-pocket relay: throttling ${pathsText} to ${bpsText}KB/s (WAN only; LAN bypasses the relay) | 公网限速 ${pathsText} → ${bpsText}KB/s`);
  }

  let killed = false;
  let ws = null;
  let registration = null;
  /**
   * 是否已经收到 registered 帧。
   * 这个标志决定"断线"该怎么处理：注册成功前的断开 = 启动失败（reject 给上层），
   * 注册成功后的断开 = 链路掉了（emitExit + 退避重连）。
   * 曾经用 connect() 内的局部 settled，注册成功时忘了置位，导致注册后任何一次
   * 断线都走"启动失败"分支、既不上报也不重连（隧道静默变砖）。
   */
  let registered = false;
  let exitCode = 0;
  const exitHandlers = new Set();
  const streams = new Map(); // id → { kind:'http'|'ws', ... }
  /** 单条 HTTP 流的状态：{ kind:'http', req, res, pending:[], pendingBytes:0, paused } */
  let retryTimer = null;
  let heartbeatTimer = null;
  let lastSeenAt = Date.now();
  const INITIAL_BACKOFF_MS = 1000;
  let backoff = INITIAL_BACKOFF_MS;

  function emitExit(code) {
    exitCode = code;
    for (const cb of exitHandlers) {
      try { cb(code); } catch { /* 忽略 */ }
    }
  }

  /** 统一的发送入口：连不上时静默丢帧（上层靠心跳发现隧道死亡）。 */
  function send(buf) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(buf);
      return true;
    } catch {
      return false;
    }
  }

  function sendJson(type, id, obj) {
    send(jsonFrame(type, id, obj));
  }

  function sendError(id, message) {
    sendJson(TYPE.HTTP_ERROR, id, { message: truncateUtf8(message, 512) });
  }

  /** 清掉一条流（不触发对端 close 帧）。 */
  function dropStream(id) {
    const s = streams.get(id);
    if (!s) return;
    streams.delete(id);
    if (s.kind === 'http') {
      try { s.req?.destroy(); } catch { /* 忽略 */ }
      try { s.res?.destroy(); } catch { /* 忽略 */ }
    } else {
      try { s.ws?.terminate(); } catch { /* 忽略 */ }
    }
  }

  function dropAllStreams() {
    for (const id of [...streams.keys()]) dropStream(id);
  }

  /** 把排队中的响应块尽量发出去；返回是否已排空。 */
  function pumpStream(id, s) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    if (s.rateBps > 0) {
      // 按 25ms 一拍补令牌：速率由 rateBps 决定，和发送频率无关
      const now = Date.now();
      s.tokens = Math.min(s.rateBps, s.tokens + ((now - s.lastRefill) * s.rateBps) / 1000);
      s.lastRefill = now;
    }
    while (s.pending.length > 0) {
      if (ws.bufferedAmount > MAX_TUNNEL_BUFFERED_BYTES / 2) return false;
      const chunk = s.pending[0];
      if (s.rateBps > 0) {
        if (s.tokens < 1) return false; // 这一拍额度用完了，等下一个 tick
        if (chunk.length > s.tokens) {
          // 额度不够一整块：切一段发，剩下的留在队首（不能整块丢，SSE 是字节流）
          const take = Math.max(1, Math.floor(s.tokens));
          s.tokens -= take;
          s.pending[0] = chunk.subarray(take);
          s.pendingBytes -= take;
          if (!send(encodeFrame(TYPE.HTTP_CHUNK, id, chunk.subarray(0, take)))) return false;
          continue;
        }
        s.tokens -= chunk.length;
      }
      s.pending.shift();
      s.pendingBytes -= chunk.length;
      if (!send(encodeFrame(TYPE.HTTP_CHUNK, id, chunk))) return false;
    }
    // 队列降到低水位以下才恢复上游，避免「暂停-恢复」来回抖
    if (s.paused && s.res && s.pendingBytes <= MAX_HTTP_RESPONSE_PENDING_BYTES / 4) {
      s.paused = false;
      try { s.res.resume(); } catch { /* 忽略 */ }
    }
    return true;
  }

  const pumpTimer = setInterval(() => {
    for (const [id, s] of streams) {
      if (s.kind !== 'http') continue;
      if (s.pending.length === 0 && s.ended) {
        // 积压已排空、上游也结束了 → 补发 httpEnd（见 res.on('end') 的分支）
        send(encodeFrame(TYPE.HTTP_END, id));
        streams.delete(id);
        continue;
      }
      if (s.pending.length > 0) pumpStream(id, s);
    }
  }, PUMP_INTERVAL_MS);
  pumpTimer.unref?.();

  function onFrame(type, id, payload) {
    lastSeenAt = Date.now();
    backoff = 1000; // 收到任何帧就认为链路健康，重置退避
    switch (type) {
      case TYPE.REGISTERED: {
        const msg = parseJson(payload) ?? {};
        const publicUrl = typeof msg.publicUrl === 'string' && msg.publicUrl
          ? msg.publicUrl
          : `https://${publicHost}`;
        registered = true;
        // 注册成功就把上一次的退避状态清干净：否则失败的 retryTimer 句柄会一直挂着，
        // 之后的 scheduleReconnect 会被 `if (retryTimer) return` 直接吞掉，
        // 表现为「中转重启一次，隧道就再也不重连」。
        if (retryTimer) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        backoff = INITIAL_BACKOFF_MS;
        onPhase('ready');
        logInfo('dsh-pocket relay: registered | 自建中转已注册：%s', publicUrl);
        registration?.resolve({ url: publicUrl, kill, onExit });
        return;
      }
      case TYPE.PING:
        send(encodeFrame(TYPE.PONG, 0));
        return;
      case TYPE.PONG:
        return;
      case TYPE.HTTP_REQUEST:
        handleHttpRequest(id, payload);
        return;
      case TYPE.HTTP_BODY:
        handleHttpBody(id, payload);
        return;
      case TYPE.HTTP_CANCEL:
        dropStream(id);
        return;
      case TYPE.WS_UPGRADE:
        handleWsUpgrade(id, payload);
        return;
      case TYPE.WS_TEXT:
        forwardToWs(id, payload, false);
        return;
      case TYPE.WS_BINARY:
        forwardToWs(id, payload, true);
        return;
      case TYPE.WS_CLOSE:
        closeUpstreamWs(id, payload);
        return;
      default:
        // 未知类型（将来扩展）：忽略，不打断隧道
        logWarn?.('dsh-pocket relay: unknown frame type 0x%s | 未知帧类型', type.toString(16));
    }
  }

  function handleHttpRequest(id, payload) {
    const msg = parseJson(payload);
    if (!msg) return sendError(id, 'bad request frame');
    if (streams.size >= MAX_CONCURRENT_HTTP) return sendError(id, 'too many concurrent requests');
    const { headers, hostile } = buildUpstreamHeaders(msg.headers, { host: publicHost });
    if (hostile) return sendError(id, 'conflicting content-length/transfer-encoding');
    if (!isSafePath(msg.path)) return sendError(id, 'bad request path');
    const method = String(msg.method ?? 'GET').toUpperCase();

    const rateBps = throttle.bps > 0 && throttle.paths.some((p) => String(msg.path).includes(p))
      ? throttle.bps
      : 0;
    const s = {
      kind: 'http', req: null, res: null, pending: [], pendingBytes: 0, paused: false, ended: false,
      // 令牌桶：容量 = 1 秒的额度，允许一秒的突发，长期不超 rateBps
      rateBps, tokens: rateBps, lastRefill: Date.now(),
    };
    streams.set(id, s);

    let req;
    try {
      req = http.request({
        host: '127.0.0.1',
        port,
        method,
        path: msg.path,
        headers,
      });
    } catch (err) {
      streams.delete(id);
      return sendError(id, err?.message ?? 'request failed');
    }
    s.req = req;
    req.setTimeout(UPSTREAM_HEADER_TIMEOUT_MS, () => {
      sendError(id, 'upstream timeout');
      dropStream(id);
    });
    req.on('response', (res) => {
      s.res = res;
      sendJson(TYPE.HTTP_HEAD, id, {
        status: res.statusCode ?? 502,
        headers: buildDownstreamHeaders(res.headers),
      });
      res.on('data', (chunk) => {
        if (!streams.has(id)) return;
        // 限流的流一律排队，由 pumpStream 按令牌桶节奏发；直接 send 会绕过限速
        if (s.rateBps > 0) {
          s.pending.push(Buffer.from(chunk));
          s.pendingBytes += chunk.length;
          if (s.pendingBytes > MAX_HTTP_RESPONSE_PENDING_BYTES) {
            logWarn?.('dsh-pocket relay: throttled stream pending overflow, aborting %s', id);
            dropStream(id);
            return;
          }
          // 攒到半程就暂停上游，让生产端（ego）自己慢下来，而不是无限堆内存
          if (!s.paused && s.pendingBytes > MAX_HTTP_RESPONSE_PENDING_BYTES / 2) {
            s.paused = true;
            try { res.pause(); } catch { /* 忽略 */ }
          }
          return;
        }
        if (ws?.bufferedAmount > MAX_TUNNEL_BUFFERED_BYTES / 2) {
          s.pending.push(Buffer.from(chunk));
          s.pendingBytes += chunk.length;
          if (s.pendingBytes > MAX_HTTP_RESPONSE_PENDING_BYTES) {
            // 审计 F8：宁可断这一条流，也不让内存无限增长
            logWarn?.('dsh-pocket relay: response pending overflow, aborting stream %s', id);
            dropStream(id);
            return;
          }
          if (!s.paused) {
            s.paused = true;
            try { res.pause(); } catch { /* 忽略 */ }
          }
          return;
        }
        // 大响应分块发送，避免单帧超过 8MB 上限
        for (let off = 0; off < chunk.length; off += HTTP_RESPONSE_CHUNK_BYTES) {
          const part = chunk.subarray(off, off + HTTP_RESPONSE_CHUNK_BYTES);
          if (!send(encodeFrame(TYPE.HTTP_CHUNK, id, part))) {
            s.pending.push(Buffer.from(chunk.subarray(off)));
            s.pendingBytes += chunk.length - off;
            break;
          }
        }
      });
      res.on('end', () => {
        if (!streams.has(id)) return;
        // 排空剩余块再发 httpEnd；有积压则交给定时器，这里标记结束
        if (s.pending.length > 0) {
          s.ended = true;
          return;
        }
        send(encodeFrame(TYPE.HTTP_END, id));
        streams.delete(id);
      });
      res.on('error', (err) => {
        sendError(id, err?.message ?? 'response error');
        dropStream(id);
      });
    });
    req.on('error', (err) => {
      sendError(id, err?.message ?? 'request error');
      dropStream(id);
    });
  }

  function handleHttpBody(id, payload) {
    const s = streams.get(id);
    if (!s || s.kind !== 'http' || !s.req) return;
    if (payload.length === 0) {
      try { s.req.end(); } catch { /* 已结束 */ }
      return;
    }
    try {
      s.req.write(payload);
    } catch (err) {
      sendError(id, err?.message ?? 'write failed');
      dropStream(id);
    }
  }

  function handleWsUpgrade(id, payload) {
    const msg = parseJson(payload);
    if (!msg) return sendJson(TYPE.WS_ERROR, id, { message: 'bad upgrade frame' });
    if (!isSafePath(msg.path)) return sendJson(TYPE.WS_ERROR, id, { message: 'bad upgrade path' });
    const { headers } = buildUpstreamHeaders(msg.headers, { host: publicHost });
    let up;
    try {
      up = new WebSocket(`ws://127.0.0.1:${port}${msg.path}`, {
        headers,
        perMessageDeflate: false,
        maxPayload: MAX_FRAME_BYTES,
        handshakeTimeout: UPSTREAM_HEADER_TIMEOUT_MS,
      });
    } catch (err) {
      const status = statusOfUpgradeError(err);
      return sendJson(TYPE.WS_ERROR, id, status
        ? { message: err?.message ?? 'upgrade failed', status }
        : { message: err?.message ?? 'upgrade failed' });
    }
    const s = { kind: 'ws', ws: up, opened: false };
    streams.set(id, s);
    up.on('open', () => {
      s.opened = true;
      send(encodeFrame(TYPE.WS_OPEN, id));
    });
    up.on('message', (data, isBinary) => {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
      // 同 relay 侧：WS 消息不能切片，切片等于把一条 JSON 拆成几帧。
      if (buf.length > MAX_FRAME_BYTES) {
        const sig = Buffer.alloc(2);
        sig.writeUInt16BE(1009, 0);
        send(encodeFrame(TYPE.WS_CLOSE, id, sig));
        try { up.terminate(); } catch { /* 忽略 */ }
        return;
      }
      send(encodeFrame(isBinary ? TYPE.WS_BINARY : TYPE.WS_TEXT, id, buf));
    });
    up.on('close', (code) => {
      if (!streams.has(id)) return;
      const sig = Buffer.alloc(2);
      sig.writeUInt16BE(Number.isInteger(code) && code > 0 ? code : 1000, 0);
      send(encodeFrame(TYPE.WS_CLOSE, id, sig));
      streams.delete(id);
    });
    up.on('error', (err) => {
      if (s.opened) {
        // 已经对浏览器开口了：用 close 帧收尾，否则浏览器侧会挂着一个死连接
        const sig = Buffer.alloc(2);
        sig.writeUInt16BE(1011, 0);
        send(encodeFrame(TYPE.WS_CLOSE, id, sig));
      } else {
        // 带上握手失败时的 HTTP 状态码（ws 的报错形如 "Unexpected server response: 401"）。
        // 中转据此把真实状态回给浏览器：401 就是「没登录/口令失效」，
        // 让浏览器自己跳回 PIN 页，而不是收到 502 之后每隔十几秒无限重试。
        const status = statusOfUpgradeError(err);
        sendJson(TYPE.WS_ERROR, id, status
          ? { message: truncateUtf8(err?.message ?? 'upstream ws error', 512), status }
          : { message: truncateUtf8(err?.message ?? 'upstream ws error', 512) });
      }
      streams.delete(id);
    });
  }

  function forwardToWs(id, payload, binary) {
    const s = streams.get(id);
    if (!s || s.kind !== 'ws') return;
    try {
      // 文本帧必须发字符串。ws 用 Buffer 发文本帧时，对端（DSH 的 gateway）
      // 拿到的是 Buffer 而不是 string，会判成 "invalid Remote stream frame" 并
      // close(4002) —— 手机上是「历史加载失败：Remote stream WebSocket closed」，
      // 因为会话历史正是走这条 /api/remote.mux 文本流。
      s.ws.send(binary ? payload : payload.toString('utf8'), { binary });
    } catch {
      /* 上游已关闭：等 close 帧收尾 */
    }
  }

  function closeUpstreamWs(id, payload) {
    const s = streams.get(id);
    if (!s || s.kind !== 'ws') return;
    let code = 1000;
    if (payload.length >= 2) code = payload.readUInt16BE(0);
    if (!Number.isInteger(code) || code < 1000 || code > 4999) code = 1000;
    try { s.ws.close(code); } catch { /* 忽略 */ }
    streams.delete(id);
  }

  /** 建连 → 注册 → resolve。断线后按退避重连（除非 kill）。 */
  function connect() {
    return new Promise((resolve, reject) => {
      registration = { resolve, reject };
      registered = false;
      onPhase('registering');

      let socket;
      try {
        socket = new WebSocket(url, {
          perMessageDeflate: false,
          maxPayload: MAX_FRAME_BYTES,
          handshakeTimeout: 15_000,
        });
      } catch (err) {
        reject(err);
        return;
      }
      ws = socket;
      const decoder = createFrameDecoder(onFrame, {
        onError: (err) => logWarn?.('dsh-pocket relay: frame error: %s', err?.message ?? err),
      });
      const failTimer = setTimeout(() => {
        if (registered) return;
        try { socket.terminate(); } catch { /* 忽略 */ }
        reject(new Error('自建中转注册超时（检查地址/密钥/证书） | relay registration timed out'));
      }, 20_000);
      failTimer.unref?.();

      socket.on('open', () => {
        lastSeenAt = Date.now();
        send(jsonFrame(TYPE.REGISTER, 0, { instanceId, name, secret }));
        onPhase('registering');
      });
      socket.on('message', (data) => {
        decoder.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
      });
      socket.on('close', (code, reasonBuf) => {
        if (process.env.RELAY_DEBUG) console.error('[relay-client] tunnel socket closed', { code, registered });
        // 这一条连接已经死了：把心跳停掉，但保留 registered 语义用于下面的分支判断
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
        clearTimeout(failTimer);
        dropAllStreams();
        const reason = reasonBuf?.length ? truncateUtf8(reasonBuf.toString('utf8'), 200) : '';
        if (!registered) {
          reject(new Error(`自建中转被拒绝（code=${code}${reason ? `, ${reason}` : ''}） | relay closed the tunnel (code=${code})`));
          return;
        }
        // 已注册成功后断开 → 自动重连。
        // 注意：只有"不该再连"的情况才算隧道结束（emitExit）。中转重启（1001 going away）、
        // 网络抖动（1006）都只是链路掉了——emitExit 会让调用方把状态打成故障并停掉，
        // 表现为「服务器重启一次，隧道就再也不回来」。
        if (killed) return;
        if (code === CLOSE_REPLACED) {
          // 同一个 instanceId 被另一个连接顶替（通常是自己重启后旧进程还活着）。
          // 这里绝不能重连：两个进程会互相顶替，形成无限拉锯。
          logWarn?.('dsh-pocket relay: replaced by another connection, not reconnecting | 已被另一个连接顶替，本隧道停止重连');
          killed = true;
          emitExit(code);
          return;
        }
        logWarn?.(
          'dsh-pocket relay: tunnel connection lost (code=%s), reconnecting | 自建中转连接断开（code=%s），重连中',
          code,
          code,
        );
        scheduleReconnect(code);
      });
      socket.on('error', (err) => {
        if (!registered) {
          clearTimeout(failTimer);
          reject(err instanceof Error ? err : new Error(String(err)));
        } else {
          logWarn?.('dsh-pocket relay: socket error: %s', err?.message ?? err);
        }
      });

      heartbeatTimer = setInterval(() => {
        const stale = Date.now() - lastSeenAt > PONG_TIMEOUT_MS;
        if (stale) {
          logWarn?.('dsh-pocket relay: heartbeat timeout, reconnecting | 心跳超时，重连中');
          try { socket.terminate(); } catch { /* 忽略 */ }
          return;
        }
        send(encodeFrame(TYPE.PING, 0));
      }, HEARTBEAT_INTERVAL_MS);
      heartbeatTimer.unref?.();
    });
  }

  function scheduleReconnect(code) {
    if (killed || retryTimer) {
      if (process.env.RELAY_DEBUG) {
        console.error('[relay-client] skip reconnect', { killed, hasRetryTimer: Boolean(retryTimer), code });
      }
      return;
    }
    const wait = Math.round(backoff * (0.8 + Math.random() * 0.4));
    backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
    logInfo('dsh-pocket relay: reconnecting in %dms (code=%s) | 自建中转 %dms 后重连', wait, code, wait);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (killed) return;
      onPhase('registering');
      connect().catch((err) => {
        logWarn?.('dsh-pocket relay: reconnect failed: %s', err?.message ?? err);
        scheduleReconnect(0);
      });
    }, wait);
    // 注意：这里绝不要 unref()。
    // 断线后 socket 已销毁、心跳定时器也是 unref 的，若重连定时器再 unref，
    // Node 的事件循环就没有任何 ref 句柄了 —— 进程会「安静地退出」，
    // 表现为「中转一重启，隧道再也不回来」，而且日志停在 socket closed 那一行。
    // 隧道守护进程必须靠这个定时器活着。
  }

  function kill() {
    killed = true;
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
    clearInterval(pumpTimer);
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    dropAllStreams();
    try { ws?.close(1000); } catch { /* 忽略 */ }
    ws = null;
  }

  function onExit(cb) {
    exitHandlers.add(cb);
    if (killed) cb(exitCode);
    return () => exitHandlers.delete(cb);
  }

  const onAbort = () => kill();
  signal?.addEventListener?.('abort', onAbort, { once: true });
  if (signal?.aborted) {
    kill();
    throw new Error('隧道启动已取消 | tunnel start aborted');
  }

  try {
    return await connect();
  } catch (err) {
    kill();
    throw err;
  }
}
