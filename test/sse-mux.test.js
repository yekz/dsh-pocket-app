import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';

import { createSseMuxSession, createSseMuxWebSocketServer, parseSseChunk, isMuxablePath, SSE_MUX_PATH } from '../lib/sse-mux.mjs';
import { SSE_MUX_SHIM } from '../lib/proxy.mjs';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

test('SSE 解析：一次多个事件、CRLF、id/retry、半帧留在 rest', () => {
  const text = 'retry: 1500\nid: 42\nevent: tick\ndata: {"a":1}\n\n' + 'data: line1\r\ndata: line2\r\n\r\n' + 'data: 半截';
  const [events, rest] = parseSseChunk(text);
  assert.equal(events.length, 2);
  assert.deepEqual([events[0].event, events[0].data, events[0].lastEventId, events[0].retry], ['tick', '{"a":1}', '42', 1500]);
  assert.equal(events[1].data, 'line1\nline2');
  assert.equal(rest, 'data: 半截');
});

test('可合流路径：只接受相对路径，拒绝绝对 URI 与控制字符', () => {
  assert.equal(isMuxablePath('/plugins/events'), true);
  assert.equal(isMuxablePath('/git/events?path=%2Ftmp'), true);
  assert.equal(isMuxablePath('//evil.example/x'), false);
  assert.equal(isMuxablePath('http://evil.example/'), false);
  assert.equal(isMuxablePath('/a\r\nb'), false);
  assert.equal(isMuxablePath(''), false);
});

test('合流服务端：一条 WS 订阅多条 SSE，事件、结束、错误各自投递', async (t) => {
  const upstream = http.createServer((req, res) => {
    if (req.url === '/s1') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: 一\n\n');
      setTimeout(() => {
        res.write('event: tick\ndata: 二\nid: 9\n\n');
        setTimeout(() => res.end(), 20);
      }, 20);
      return;
    }
    if (req.url === '/s2') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: keep\n\n');
      return; // 常驻，不结束
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('nope');
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const upPort = upstream.address().port;

  const wss = createSseMuxWebSocketServer({ WebSocketServer });
  const front = http.createServer((req, res) => { res.writeHead(404); res.end(); });
  front.on('upgrade', (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      createSseMuxSession({ ws, req, upstream: { host: '127.0.0.1', port: upPort } });
    });
  });
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  const frontPort = front.address().port;

  const received = [];
  const ws = new WebSocket(`ws://127.0.0.1:${frontPort}${SSE_MUX_PATH}`);
  ws.on('message', (raw) => received.push(JSON.parse(String(raw))));

  t.after(() => {
    try { ws.terminate(); } catch {}
    try { wss.close(); } catch {}
    front.closeAllConnections?.();
    front.close();
    upstream.closeAllConnections?.();
    upstream.close();
  });

  await new Promise((r) => ws.once('open', r));
  ws.send(JSON.stringify({ op: 'sub', id: 'a', path: '/s1' }));
  ws.send(JSON.stringify({ op: 'sub', id: 'b', path: '/s2' }));
  ws.send(JSON.stringify({ op: 'sub', id: 'c', path: '/missing' }));
  ws.send(JSON.stringify({ op: 'sub', id: 'd', path: 'http://evil.example/' }));

  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    if (received.some((m) => m.op === 'err' && m.id === 'c') && received.some((m) => m.op === 'end' && m.id === 'a')) break;
    await delay(50);
  }

  const opens = received.filter((m) => m.op === 'open').map((m) => m.id).sort();
  assert.deepEqual(opens, ['a', 'b']);

  const eventsA = received.filter((m) => m.op === 'event' && m.id === 'a');
  assert.deepEqual(eventsA.map((m) => [m.event, m.data]), [['message', '一'], ['tick', '二']]);
  assert.equal(eventsA[1].lastEventId, '9');

  assert.ok(received.some((m) => m.op === 'end' && m.id === 'a'), 'a 应收到 end');
  assert.ok(received.some((m) => m.op === 'event' && m.id === 'b' && m.data === 'keep'), 'b 应收到常驻事件');
  const errC = received.find((m) => m.op === 'err' && m.id === 'c');
  assert.equal(errC.status, 404);
  assert.ok(received.some((m) => m.op === 'err' && m.id === 'd' && m.message === 'bad path'), '绝对 URI 必须被拒');
  assert.ok(!received.some((m) => m.id === 'd' && m.op === 'open'));
});

test('满额时同 id 重订阅应放行，不能被误判为超出订阅上限', async (t) => {
  // 上游只回 200 且保持连接，避免 res 'end' 把订阅删掉影响计数。
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: keep\n\n');
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const upPort = upstream.address().port;

  const received = [];
  const handlers = {};
  const ws = {
    readyState: 1,
    on: (ev, fn) => { handlers[ev] = fn; },
    send: (raw) => { received.push(JSON.parse(raw)); },
    close: () => {},
  };
  const session = createSseMuxSession({ ws, req: { headers: {} }, upstream: { host: '127.0.0.1', port: upPort } });
  const emit = (obj) => handlers.message(JSON.stringify(obj));
  t.after(() => {
    try { session.close(); } catch {}
    upstream.closeAllConnections?.();
    upstream.close();
  });

  for (let i = 0; i < 48; i++) emit({ op: 'sub', id: `s${i}`, path: '/sse' });
  assert.equal(session.subscriptions(), 48, '应正好占满 48 路');

  emit({ op: 'sub', id: 's0', path: '/sse' });
  await delay(50);
  assert.ok(
    !received.some((m) => m.id === 's0' && m.op === 'err' && m.message === 'too many subscriptions'),
    '满额时同 id 重订阅是替换，不该被误判为超出订阅上限',
  );
  assert.equal(session.subscriptions(), 48, '同 id 替换后订阅数不变');
});

test('取消订阅会清掉上游响应头定时器，不留残留', async (t) => {
  // spy 出「长定时器」（响应头超时），验证 unsub 后它被清掉。
  const origSet = globalThis.setTimeout;
  const origClear = globalThis.clearTimeout;
  const longTimers = new Set();
  globalThis.setTimeout = (fn, ms, ...args) => {
    const handle = origSet(fn, ms, ...args);
    if (typeof ms === 'number' && ms >= 10_000) longTimers.add(handle);
    return handle;
  };
  globalThis.clearTimeout = (handle) => {
    longTimers.delete(handle);
    return origClear(handle);
  };
  t.after(() => {
    globalThis.setTimeout = origSet;
    globalThis.clearTimeout = origClear;
  });

  const upstream = http.createServer(() => {}); // 一直不回响应头
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const handlers = {};
  const ws = {
    readyState: 1,
    on: (ev, fn) => { handlers[ev] = fn; },
    send: () => {},
    close: () => {},
  };
  const session = createSseMuxSession({
    ws, req: { headers: {} }, upstream: { host: '127.0.0.1', port: upstream.address().port },
  });
  t.after(() => {
    try { session.close(); } catch {}
    upstream.closeAllConnections?.();
    upstream.close();
  });

  const emit = (obj) => handlers.message(JSON.stringify(obj));
  const before = longTimers.size;
  emit({ op: 'sub', id: 's1', path: '/slow' });
  await delay(50);
  assert.equal(longTimers.size, before + 1, '订阅应挂一个响应头超时定时器');

  emit({ op: 'unsub', id: 's1' });
  assert.equal(longTimers.size, before, '取消订阅应清掉定时器，不留残留');
});

test('注入脚本：把 6 条 EventSource 收敛到 1 条 WebSocket，并保留事件语义', async (t) => {
  // 用假的 self / WebSocket 跑一遍 shim，验证它真的只开一条连接、订阅逐条下推、
  // 事件能派发到 onmessage / addEventListener，close 之后不再收。
  const sockets = [];
  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      this.onopen = null; this.onmessage = null; this.onclose = null; this.onerror = null;
      sockets.push(this);
      setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0);
    }
    send(data) { this.sent.push(JSON.parse(data)); }
    close() { this.readyState = 3; this.onclose?.(); }
    emit(obj) { this.onmessage?.({ data: JSON.stringify(obj) }); }
  }
  const fakeSelf = { WebSocket: FakeWebSocket, EventSource: class { constructor() { this.readyState = 0; } close() {} } };
  const location = { href: 'http://127.0.0.1:3081/', origin: 'http://127.0.0.1:3081', host: '127.0.0.1:3081', protocol: 'http:' };

  const source = SSE_MUX_SHIM.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '');
  const factory = new Function('self', 'location', 'URL', 'setTimeout', 'WebSocket', source);
  factory(fakeSelf, location, URL, setTimeout, FakeWebSocket);

  // 构造 6 条，应该只建 1 条 WS
  const paths = ['/plugins/events', '/api/ego/stream', '/api/task-board/events', '/dsh-hot-reload/events', '/api/our-free-model/events', '/git/events?path=%2Ftmp'];
  const sources = paths.map((p) => new fakeSelf.EventSource(p, {}));
  await delay(20);
  assert.equal(sockets.length, 1, '6 条 EventSource 只能开 1 条 WebSocket');

  const sock = sockets[0];
  const subs = sock.sent.filter((m) => m.op === 'sub').map((m) => m.path).sort();
  assert.deepEqual(subs, [...paths].sort());

  // 事件派发
  let got = null;
  sources[0].onmessage = (ev) => { got = ev.data; };
  sock.emit({ op: 'open', id: sources[0]._id });
  assert.equal(sources[0].readyState, 1);
  sock.emit({ op: 'event', id: sources[0]._id, event: 'message', data: 'hello' });
  assert.equal(got, 'hello');

  let tickData = null;
  sources[1].addEventListener('tick', (ev) => { tickData = ev.data; });
  sock.emit({ op: 'event', id: sources[1]._id, event: 'tick', data: 'tickdata' });
  assert.equal(tickData, 'tickdata');

  // close 之后 unsub，且不再派发
  sources[2].close();
  assert.ok(sock.sent.some((m) => m.op === 'unsub' && m.id === sources[2]._id));
  let afterClose = 0;
  sources[2].onmessage = () => { afterClose++; };
  sock.emit({ op: 'event', id: sources[2]._id, event: 'message', data: 'ignored' });
  assert.equal(afterClose, 0);

  t.after(() => { try { sock.close(); } catch {} });
});
