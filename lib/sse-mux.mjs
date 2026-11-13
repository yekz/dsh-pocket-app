/**
 * SSE 合流（sse-mux）：把页面上 N 条 EventSource 长连接合并成 1 条 WebSocket。
 *
 * 为什么需要它：浏览器的 HTTP/1.1 对同一个 origin 只给 6 条连接。DSH 的页面常驻
 * 正好 6 条 SSE（/plugins/events、/api/ego/stream、/api/task-board/events、
 * /dsh-hot-reload/events、/api/our-free-model/events、/git/events），槽位一满，
 * 之后任何 HTTP 请求（积分面板的 /plugins/*\/usage、/api/channel-pack…）都发不
 * 出去：请求排队到客户端超时（实测 rq=0、45s abort），面板就永远停在「正在读取」。
 * 把 6 条并成 1 条 WS，连接池立刻空出来，局域网与公网都一样受益。
 *
 * 协议（JSON 文本帧）：
 *   客户端 → 服务端  {op:'sub', id, path}      订阅一条 SSE（path 含查询串）
 *                    {op:'unsub', id}          取消
 *   服务端 → 客户端  {op:'open', id}           上游已回 200
 *                    {op:'event', id, event, data, lastEventId, retry}
 *                    {op:'end', id, retry?}     上游正常结束（客户端自行重连）
 *                    {op:'err', id, message, status}
 *
 * 安全：本模块只允许订阅「本机上游」的路径，且路径必须是 / 开头的相对路径；
 * 不接受绝对 URI、不接受 CR/LF。订阅请求一律带上页面的 Cookie（同源访问的
 * 凭据语义不变），Host 强制改写成上游权威——与 proxy.mjs 的普通请求一致。
 */
import http from 'node:http';

/** 单连接最多同时订阅几条流（正常页面 6–8 条，留余量）。 */
const MAX_SUBSCRIPTIONS = 48;
/** 单条流允许缓存多少字节还没凑出完整事件（防止无换行的大块数据吃内存）。 */
const MAX_PENDING_BYTES = 1024 * 1024;
/** 上游响应头超时。 */
const UPSTREAM_HEADER_TIMEOUT_MS = 20000;

const FORWARD_DROP = new Set([
  'connection', 'keep-alive', 'proxy-authorization', 'proxy-authenticate',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'accept-encoding',
]);

/** 只接受同源的相对路径；拒绝绝对 URI、协议相对地址与控制字符。 */
export function isMuxablePath(value) {
  const path = String(value ?? '');
  if (!path.startsWith('/')) return false;
  if (path.startsWith('//')) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path)) return false;
  if (path.includes(' ')) return false;
  return true;
}

/** 把 SSE 文本切成事件（按空行分隔），返回 [events, rest]。 */
export function parseSseChunk(buffer) {
  const events = [];
  let rest = buffer;
  for (;;) {
    const match = /\r?\n\r?\n/.exec(rest);
    if (!match) break;
    const block = rest.slice(0, match.index);
    rest = rest.slice(match.index + match[0].length);
    if (!block.trim()) continue;
    let event = 'message';
    let data = '';
    let lastEventId = '';
    let retry;
    let hasData = false;
    for (const rawLine of block.split(/\r?\n/)) {
      if (!rawLine || rawLine.startsWith(':')) continue;
      const colon = rawLine.indexOf(':');
      const field = colon === -1 ? rawLine : rawLine.slice(0, colon);
      let value = colon === -1 ? '' : rawLine.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') event = value;
      else if (field === 'data') { data += (hasData ? '\n' : '') + value; hasData = true; }
      else if (field === 'id') lastEventId = value;
      else if (field === 'retry') { const n = Number(value); if (Number.isFinite(n) && n >= 0) retry = n; }
    }
    if (!hasData) continue;
    events.push({ event, data, lastEventId, retry });
  }
  return [events, rest];
}

/** 由 WS 握手请求里挑出可以带进上游 SSE 请求的头。 */
function upstreamSseHeaders(req, upstream) {
  const out = {};
  for (const [k, v] of Object.entries(req.headers ?? {})) {
    const key = k.toLowerCase();
    if (FORWARD_DROP.has(key)) continue;
    if (key.startsWith('sec-websocket-')) continue;
    if (Array.isArray(v)) out[key] = v.join(', ');
    else if (typeof v === 'string') out[key] = v;
  }
  out.host = `${upstream.host}:${upstream.port}`;
  out.accept = 'text/event-stream';
  out['cache-control'] = 'no-store';
  return out;
}

/** 合流端点的固定路径（代理自己处理，不转给上游）。 */
export const SSE_MUX_PATH = '/__dsh-pocket/sse-mux';

/** 建一个 noServer 的 WebSocketServer，由代理在 upgrade 时自己 fed。 */
export function createSseMuxWebSocketServer(wsModule, options = {}) {
  return new wsModule.WebSocketServer({ noServer: true, maxPayload: options.maxPayload ?? 1024 * 1024 });
}

/**
 * 真正干活的东西：一条 WS ↔ 多条上游 SSE。
 *
 * 与 createSseMux 分开，是因为 upgrade 的接管（wss.handleUpgrade）必须由调用方
 * 的 http server 负责——这里只管协议。
 */
export function createSseMuxSession({ ws, req, upstream, log = null, agent = null }) {
  const note = (msg) => { try { log?.(msg); } catch {} };
  const subs = new Map();
  const baseHeaders = upstreamSseHeaders(req, upstream);
  let closed = false;

  function send(obj) {
    if (closed || ws.readyState !== 1) return;
    try { ws.send(JSON.stringify(obj)); } catch {}
  }

  function closeAll() {
    for (const sub of subs.values()) sub.destroy();
    subs.clear();
  }

  function subscribe(id, path) {
    if (subs.size >= MAX_SUBSCRIPTIONS) {
      send({ op: 'err', id, message: 'too many subscriptions' });
      return;
    }
    if (!isMuxablePath(path)) {
      send({ op: 'err', id, message: 'bad path' });
      return;
    }
    const previous = subs.get(id);
    if (previous) previous.destroy();

    const controller = { destroyed: false, upstream: null };
    subs.set(id, {
      destroy() {
        controller.destroyed = true;
        try { controller.upstream?.destroy(); } catch {}
      },
    });

    const upstreamReq = http.request({
      host: upstream.host,
      port: upstream.port,
      method: 'GET',
      path,
      headers: { ...baseHeaders, accept: 'text/event-stream' },
      agent,
    });
    controller.upstream = upstreamReq;

    const headerTimer = setTimeout(() => {
      upstreamReq.destroy(new Error('upstream header timeout'));
    }, UPSTREAM_HEADER_TIMEOUT_MS);

    upstreamReq.on('response', (res) => {
      clearTimeout(headerTimer);
      if (controller.destroyed) { res.destroy(); return; }
      if (res.statusCode !== 200) {
        send({ op: 'err', id, message: `upstream ${res.statusCode}`, status: res.statusCode });
        res.resume();
        subs.delete(id);
        return;
      }
      send({ op: 'open', id });
      let pending = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        if (controller.destroyed) return;
        pending += chunk;
        const [events, rest] = parseSseChunk(pending);
        pending = rest;
        if (pending.length > MAX_PENDING_BYTES) {
          note(`dsh-pocket sse-mux: pending overflow on ${path}`);
          send({ op: 'err', id, message: 'upstream event too large' });
          try { upstreamReq.destroy(); } catch {}
          subs.delete(id);
          return;
        }
        for (const ev of events) send({ op: 'event', id, ...ev });
      });
      res.on('end', () => {
        if (controller.destroyed) return;
        subs.delete(id);
        send({ op: 'end', id });
      });
      res.on('error', () => {
        if (controller.destroyed) return;
        subs.delete(id);
        send({ op: 'err', id, message: 'upstream stream error' });
      });
    });

    upstreamReq.on('error', (err) => {
      clearTimeout(headerTimer);
      if (controller.destroyed) return;
      subs.delete(id);
      send({ op: 'err', id, message: String(err?.message ?? err) });
    });

    upstreamReq.end();
  }

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(String(raw)); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    const id = typeof msg.id === 'string' && msg.id.length <= 64 ? msg.id : null;
    if (!id) return;
    if (msg.op === 'sub') subscribe(id, msg.path);
    else if (msg.op === 'unsub') {
      const sub = subs.get(id);
      subs.delete(id);
      sub?.destroy();
    }
  });

  ws.on('close', () => { closed = true; closeAll(); });
  ws.on('error', () => { closed = true; closeAll(); });

  return { close: () => { closed = true; closeAll(); try { ws.close(); } catch {} }, subscriptions: () => subs.size };
}
