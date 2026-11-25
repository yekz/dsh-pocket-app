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

/**
 * WS 发送背压（当前态）：多条订阅共用一条 WS，按全局 bufferedAmount 统一节流。
 * 过 512 KB 暂停所有上游响应流；回落到 128 KB 恢复；到 1 MB 时销毁「本窗口
 * 发送字节最多」的那一路并回 err，让客户端按原 id / path 重订阅。统一暂停对
 * 每条流公平，没有哪一路能独占管道；按窗口计数选受害者，避免长期总删同一路。
 * 所有订阅都暂停后不会再有新帧触发检查，所以用 200 ms 定时器轮询水位。
 */
const WS_SEND_PAUSE_BYTES = 512 * 1024;
const WS_SEND_RESUME_BYTES = WS_SEND_PAUSE_BYTES / 4;
const WS_SEND_HARD_CAP_BYTES = 1024 * 1024;
const PRESSURE_POLL_MS = 200;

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
  const parser = createSseParser();
  return [parser.push(buffer), parser.rest()];
}

/**
 * 增量 SSE 解析器（性能）：对「一次 push 只处理新字节」的版本。
 *
 * 之前的写法每次 data 事件都 `pending += chunk` 然后把整个 pending 重跑一遍
 * /\r?\n\r?\n/ 正则再 slice——数据越大扫得越多，是 O(n²)。实测一个 40KB 的
 * 大事件（工具调用结果、历史快照）被 TCP 切成 512B 分片到达时，旧实现要
 * 573.6µs/次，而整块到达只要 0.3µs（放大 2000 倍）；慢链路上一次大事件就能
 * 吃掉几毫秒 CPU，且这段是同步代码，会卡住整个代理的事件循环。
 *
 * 这里用游标 scanned 记住「已经确认没有分隔符」的位置：只从游标之后重新找分隔符，
 * 已匹配过的块不再回头扫。跨分片残留的半帧仍然保留，语义与 parseSseChunk 完全一致
 * （parseSseChunk 现在就是这个实现的薄包装）。
 */
export function createSseParser() {
  // 分隔符最长为 4 字节（\r\n\r\n），所以末尾 3 字节可能是半截分隔符，必须回退。
  const SEP_TAIL = 3;
  const sepRe = /\r?\n\r?\n/g;
  let buf = '';
  let scanned = 0;
  let consumed = 0;
  return {
    /** 喂一段新文本，返回本次凑齐的事件（可能为空数组）。 */
    push(chunk) {
      const text = String(chunk ?? '');
      if (text !== '') buf += text;
      const events = [];
      for (;;) {
        sepRe.lastIndex = scanned;
        const match = sepRe.exec(buf);
        if (!match) {
          // 没有更多完整块：游标停在「可能开始的半截分隔符」处，别把整段重扫一遍
          scanned = Math.max(consumed, buf.length - SEP_TAIL);
          break;
        }
        const block = buf.slice(consumed, match.index);
        consumed = match.index + match[0].length;
        scanned = consumed;
        const ev = parseSseBlock(block);
        if (ev) events.push(ev);
      }
      // 丢弃已消费的前缀，避免 buf 无限增长（slice 后游标要同步回退）
      if (consumed > 0) {
        buf = buf.slice(consumed);
        scanned -= consumed;
        if (scanned < 0) scanned = 0;
        consumed = 0;
      }
      return events;
    },
    /** 还没凑成完整事件的残留文本（仅用于断言/日志，不要再拿去重新解析）。 */
    rest() {
      return buf;
    },
  };
}

/** 解析一个完整事件块（不含分隔空行）；没有 data 字段则返回 null。 */
function parseSseBlock(block) {
  if (!block.trim()) return null;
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
  if (!hasData) return null;
  return { event, data, lastEventId, retry };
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
  let pressure = false;
  let pressureTimer = null;
  let hardCapArmed = true;
  let shedding = false;

  function bufferedBytes() {
    const n = ws.bufferedAmount;
    return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
  }

  function stopPressureTimer() {
    if (pressureTimer !== null) {
      clearInterval(pressureTimer);
      pressureTimer = null;
    }
  }

  function resetWindow() {
    for (const sub of subs.values()) sub.sentBytes = 0;
  }

  function pauseUpstreams() {
    for (const sub of subs.values()) {
      if (sub.res && !sub.paused) {
        sub.paused = true;
        try { sub.res.pause(); } catch {}
      }
    }
  }

  function resumeUpstreams() {
    for (const sub of subs.values()) {
      if (sub.res && sub.paused) {
        sub.paused = false;
        try { sub.res.resume(); } catch {}
      }
    }
  }

  function shedLoudest() {
    let victim = null;
    for (const sub of subs.values()) {
      if (!victim || sub.sentBytes > victim.sentBytes) victim = sub;
    }
    if (!victim) return;
    note(`dsh-pocket sse-mux: send backlog hard cap, dropping ${victim.path}`);
    subs.delete(victim.id);
    victim.destroy();
    // 积压没回落前不再连删第二路。
    hardCapArmed = false;
    // send() 会再调 applyPressure()，用 shedding 挡掉递归。
    shedding = true;
    try { send({ op: 'err', id: victim.id, message: 'send buffer full' }); }
    finally { shedding = false; }
    resetWindow();
  }

  function applyPressure() {
    if (closed || shedding) return;
    const bytes = bufferedBytes();
    if (bytes >= WS_SEND_HARD_CAP_BYTES) {
      if (hardCapArmed) shedLoudest();
      return;
    }
    hardCapArmed = true;
    if (bytes >= WS_SEND_PAUSE_BYTES) {
      if (!pressure) {
        pressure = true;
        pauseUpstreams();
        resetWindow();
        pressureTimer = setInterval(applyPressure, PRESSURE_POLL_MS);
        pressureTimer.unref?.();
        note(`dsh-pocket sse-mux: send backlog ${bytes}B, upstream paused`);
      }
      return;
    }
    if (pressure && bytes <= WS_SEND_RESUME_BYTES) {
      pressure = false;
      stopPressureTimer();
      resumeUpstreams();
      resetWindow();
    }
  }

  function send(obj) {
    if (closed || ws.readyState !== 1) return;
    let raw;
    try { raw = JSON.stringify(obj); ws.send(raw); } catch { return; }
    if (typeof obj.id === 'string') {
      const sub = subs.get(obj.id);
      if (sub) sub.sentBytes += Buffer.byteLength(raw);
    }
    applyPressure();
  }

  function closeAll() {
    stopPressureTimer();
    pressure = false;
    for (const sub of subs.values()) sub.destroy();
    subs.clear();
  }

  function subscribe(id, path) {
    // 同 id 是替换，不占新名额：满额时重订阅应放行，否则客户端重连永远被拒。
    if (!subs.has(id) && subs.size >= MAX_SUBSCRIPTIONS) {
      send({ op: 'err', id, message: 'too many subscriptions' });
      return;
    }
    if (!isMuxablePath(path)) {
      send({ op: 'err', id, message: 'bad path' });
      return;
    }
    const previous = subs.get(id);
    if (previous) previous.destroy();

    // headerAbort 只管响应头定时器：destroy（含 unsub / 同 id 替换 / 连接关闭）
    // 时要清掉它，否则上游一直不回响应头时，定时器会挂到 UPSTREAM_HEADER_TIMEOUT_MS 才触发。
    const controller = { destroyed: false, upstream: null, headerAbort: new AbortController() };
    const sub = {
      id, path, res: null, paused: false, sentBytes: 0,
      destroy() {
        controller.destroyed = true;
        controller.headerAbort.abort();
        // 暂停中的响应流随上游一起销毁，不能留在 paused 状态泄漏。
        sub.res = null;
        sub.paused = false;
        try { controller.upstream?.destroy(); } catch {}
      },
    };
    subs.set(id, sub);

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
    // controller.destroy() 会 abort，这里把定时器清掉；响应/错误回调里的 clearTimeout 保留，两条路都能清。
    controller.headerAbort.signal.addEventListener('abort', () => clearTimeout(headerTimer), { once: true });

    upstreamReq.on('response', (res) => {
      clearTimeout(headerTimer);
      if (controller.destroyed) { res.destroy(); return; }
      if (res.statusCode !== 200) {
        send({ op: 'err', id, message: `upstream ${res.statusCode}`, status: res.statusCode });
        res.resume();
        sub.destroy();
        subs.delete(id);
        return;
      }
      // 水位仍在高压时，新订阅一上来就暂停，别让它趁机灌满 WS。
      sub.res = res;
      res.setEncoding('utf8');
      if (pressure) {
        sub.paused = true;
        try { res.pause(); } catch {}
      }
      send({ op: 'open', id });
      // 增量解析：只处理新到的字节，不重扫已确认过的前缀（见 createSseParser 注释）
      const parser = createSseParser();
      res.on('data', (chunk) => {
        if (controller.destroyed) return;
        const events = parser.push(chunk);
        if (parser.rest().length > MAX_PENDING_BYTES) {
          note(`dsh-pocket sse-mux: pending overflow on ${path}`);
          send({ op: 'err', id, message: 'upstream event too large' });
          sub.destroy();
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
