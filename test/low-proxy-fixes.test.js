// lib/proxy.mjs 低危审计回归用例（L-1 / L-2）
// 顺序：先在本文件上跑出 RED，再改 lib/proxy.mjs 转 GREEN。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { connect } from 'node:net';

import { createPocketProxy } from '../lib/proxy.mjs';

const CHUNK = 40 * 1024;
const GATE_LIMIT = 65536;

/**
 * 上游 403 text/plain，分三段写，总量超过代理的 64 KiB 判定阈值。
 * 每段一个 write + setImmediate，保证代理至少收到两段独立 chunk。
 */
async function upstreamOverflow403() {
  const parts = [
    Buffer.alloc(CHUNK, 0x41), // A：先被缓冲
    Buffer.alloc(CHUNK, 0x42), // B：累计超过阈值，触发 overflow
    Buffer.alloc(CHUNK, 0x43), // C：overflow 之后才到达
  ];
  const total = parts.reduce((n, b) => n + b.length, 0);
  assert.ok(total > GATE_LIMIT, '三段总量必须超过代理的 overflow 阈值');
  const server = createServer((_req, res) => {
    res.writeHead(403, {
      'content-type': 'text/plain; charset=utf-8',
      'content-length': String(total),
    });
    res.write(parts[0]);
    setImmediate(() => {
      res.write(parts[1]);
      setImmediate(() => res.end(parts[2]));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, port: server.address().port, total };
}

/**
 * 完整读取代理响应。content-length 未满足时 Node 客户端会 aborted/error，
 * 这正是 L-1 的故障现象——客户端永远等不到那部分被代理丢掉的字节。
 */
function getFullResponse(port, path) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, method: 'GET', path, headers: { accept: 'application/json' } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('aborted', () => reject(new Error('响应被中止：content-length 与实际 body 不一致')));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.setTimeout(3000, () => req.destroy(new Error('读取代理响应超时')));
    req.end();
  });
}

test('L-1: 403 text/plain 溢出 64 KiB 时保留缓冲字节，客户端收到完整 body', async () => {
  const up = await upstreamOverflow403();
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.port },
    injectHtml: '',
  });
  try {
    const res = await getFullResponse(proxy.port, '/api/probe');
    assert.equal(res.status, 403, '403 状态码原样透传');
    assert.equal(
      res.body.length,
      up.total,
      `body 必须与 content-length(${up.total}) 一致，overflow 不能丢掉已缓冲的字节`,
    );
    assert.equal(res.body[0], 0x41, 'overflow 前的缓冲字节必须发给客户端');
    assert.equal(res.body[res.body.length - 1], 0x43, 'overflow 后的字节照常透传');
  } finally {
    await proxy.close();
    await new Promise((r) => up.server.close(r));
  }
});

/** 上游对 upgrade 返回非 101，且带说明拒绝原因的 body（模拟 DSH 拒绝 WS 握手）。 */
async function upstreamRejectUpgrade() {
  const body = Buffer.from('{"error":"ws-rejected","detail":"renderer token missing"}', 'utf8');
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  server.on('upgrade', (_req, socket) => {
    socket.write(
      'HTTP/1.1 403 Forbidden\r\n'
      + 'Content-Type: application/json\r\n'
      + `Content-Length: ${body.length}\r\n`
      + 'Connection: close\r\n\r\n',
    );
    socket.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, port: server.address().port };
}

/** 裸 TCP 发 WS 握手，一直读到 socket end（或超时），返回原始响应字节。 */
function rawWsResponse(port) {
  return new Promise((resolve, reject) => {
    const sock = connect(port, '127.0.0.1', () => {
      sock.write(
        'GET /api/events.host HTTP/1.1\r\n'
        + 'Host: 127.0.0.1\r\n'
        + 'Upgrade: websocket\r\n'
        + 'Connection: Upgrade\r\n'
        + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n'
        + 'Sec-WebSocket-Version: 13\r\n\r\n',
      );
    });
    const chunks = [];
    sock.on('data', (c) => chunks.push(c));
    sock.on('end', () => resolve(Buffer.concat(chunks).toString('latin1')));
    sock.on('error', reject);
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error('非 101 握手响应读取超时'));
    }, 3000);
    sock.on('close', () => clearTimeout(timer));
  });
}

test('L-2: 上游非 101 的 WS 拒绝响应把 body 回给客户端', async () => {
  const up = await upstreamRejectUpgrade();
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.port },
    injectHtml: '',
  });
  try {
    const raw = await rawWsResponse(proxy.port);
    assert.match(raw, /^HTTP\/1\.1 403/, '非 101 状态码原样回给客户端');
    assert.match(
      raw,
      /renderer token missing/,
      '上游拒绝原因必须随 body 到达客户端，不能只转发头后丢掉正文',
    );
  } finally {
    await proxy.close();
    await new Promise((r) => up.server.close(r));
  }
});
