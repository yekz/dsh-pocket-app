// 客户端侧并发与方法白名单回归：用假中转直接推帧，观察本机代理收到的请求。
// 与 relay-security.test.js 不同，这里把「恶意中转」当成输入，验证客户端自己也要守边界。
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { WebSocketServer } from 'ws';

import { startRelayTunnel } from '../lib/relay-client.mjs';
import {
  MAX_CONCURRENT_STREAMS,
  TYPE,
  createFrameDecoder,
  encodeFrame,
  jsonFrame,
  parseJson,
} from '../lib/relay-protocol.mjs';

const SECRET = 'client-limit-secret-0123456789abcdef01234567';
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(predicate, { timeoutMs = 3000, label = '条件' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(10);
  }
  throw new Error(`${label} 在 ${timeoutMs}ms 内未满足`);
}

function framesOf(seen, type, id) {
  return seen.filter((f) => f.type === type && f.id === id);
}

/** 假中转：接受注册，记录客户端发来的帧，测试可主动往隧道里推帧。 */
async function fakeRelay(t) {
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true });
  const seen = [];
  let tunnelWs = null;
  let markRegistered;
  const ready = new Promise((r) => { markRegistered = r; });

  server.on('upgrade', (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      tunnelWs = ws;
      const decoder = createFrameDecoder((type, id, payload) => {
        seen.push({ type, id, payload });
        if (type === TYPE.REGISTER) {
          ws.send(encodeFrame(TYPE.REGISTERED, 0, {
            publicUrl: 'https://dsh.test', instanceId: 'fake', slug: 'd0', mirror: false,
          }));
          markRegistered();
        }
      });
      ws.on('message', (data) => decoder.push(Buffer.isBuffer(data) ? data : Buffer.from(data)));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    wss.clients.forEach((c) => { try { c.terminate(); } catch { /* 忽略 */ } });
    try { wss.close(); } catch { /* 忽略 */ }
    server.closeAllConnections?.();
    server.close();
  });
  return {
    port: server.address().port,
    ready,
    seen,
    send: (buf) => tunnelWs.send(buf),
  };
}

async function httpUpstream(t, onRequest) {
  const seenReqs = [];
  const server = http.createServer((req, res) => {
    seenReqs.push({ method: req.method, url: req.url });
    req.resume();
    req.on('end', () => {
      res.writeHead(200);
      res.end('ok');
    });
    onRequest?.(req, res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  return { port: server.address().port, seenReqs };
}

async function wsUpstream(t) {
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, () => { /* 只挂着，不关，保持 stream 占用 */ });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    wss.clients.forEach((c) => { try { c.terminate(); } catch { /* 忽略 */ } });
    try { wss.close(); } catch { /* 忽略 */ }
    server.closeAllConnections?.();
    server.close();
  });
  return { port: server.address().port, wss };
}

// ---- T-04：客户端自己校验方法白名单 ----

test('客户端拒绝 TRACE 帧并回 HTTP_ERROR，不把请求交给本机代理', async (t) => {
  const relay = await fakeRelay(t);
  const upstream = await httpUpstream(t);
  const tunnel = await startRelayTunnel({
    url: `ws://127.0.0.1:${relay.port}/_relay/connect`,
    secret: SECRET,
    instanceId: 'client-method-guard',
    port: upstream.port,
  });
  t.after(() => tunnel.kill());
  await relay.ready;

  relay.send(jsonFrame(TYPE.HTTP_REQUEST, 41, { method: 'TRACE', path: '/x', headers: {} }));
  await waitFor(
    () => framesOf(relay.seen, TYPE.HTTP_ERROR, 41).length > 0,
    { label: '客户端应对非法方法回 HTTP_ERROR' },
  );

  const msg = parseJson(framesOf(relay.seen, TYPE.HTTP_ERROR, 41)[0].payload);
  assert.match(msg?.message ?? '', /method|方法/i, '错误要说明是方法被拒');
  assert.equal(upstream.seenReqs.length, 0, 'TRACE 绝不能进本机代理');
});

test('客户端仍放行白名单里的 POST 帧', async (t) => {
  const relay = await fakeRelay(t);
  const upstream = await httpUpstream(t);
  const tunnel = await startRelayTunnel({
    url: `ws://127.0.0.1:${relay.port}/_relay/connect`,
    secret: SECRET,
    instanceId: 'client-method-allow',
    port: upstream.port,
  });
  t.after(() => tunnel.kill());
  await relay.ready;

  relay.send(jsonFrame(TYPE.HTTP_REQUEST, 42, { method: 'post', path: '/ok', headers: {} }));
  relay.send(encodeFrame(TYPE.HTTP_BODY, 42, Buffer.alloc(0)));
  await waitFor(() => upstream.seenReqs.length === 1, { label: 'POST 应到达本机代理' });
  assert.equal(upstream.seenReqs[0].method, 'POST', '方法必须规范化为大写');
});

// ---- T-02：客户端侧 WS 升级也要受并发上限约束 ----

test('客户端 WS 升级达到并发上限后回 WS_ERROR 且不新建上游连接', async (t) => {
  const relay = await fakeRelay(t);
  const up = await wsUpstream(t);
  const tunnel = await startRelayTunnel({
    url: `ws://127.0.0.1:${relay.port}/_relay/connect`,
    secret: SECRET,
    instanceId: 'client-ws-cap',
    port: up.port,
  });
  t.after(() => tunnel.kill());
  await relay.ready;

  for (let id = 1; id <= MAX_CONCURRENT_STREAMS; id += 1) {
    relay.send(jsonFrame(TYPE.WS_UPGRADE, id, { path: '/ws', headers: {} }));
  }
  await waitFor(
    () => up.wss.clients.size === MAX_CONCURRENT_STREAMS,
    { timeoutMs: 5000, label: '应先建满到并发上限的上游 WS' },
  );

  const overId = MAX_CONCURRENT_STREAMS + 1;
  relay.send(jsonFrame(TYPE.WS_UPGRADE, overId, { path: '/ws', headers: {} }));
  await waitFor(
    () => framesOf(relay.seen, TYPE.WS_ERROR, overId).length > 0,
    { label: '超限 WS 升级必须回 WS_ERROR' },
  );

  const msg = parseJson(framesOf(relay.seen, TYPE.WS_ERROR, overId)[0].payload);
  assert.match(msg?.message ?? '', /too many concurrent|并发/i, '错误要说明是并发超限');
  assert.equal(up.wss.clients.size, MAX_CONCURRENT_STREAMS, '超限请求不能建立新的上游连接');
});
