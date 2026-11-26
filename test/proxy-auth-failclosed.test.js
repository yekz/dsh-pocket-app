// lib/proxy.mjs 认证 fail-closed 回归用例（审计 P0-1 / H-1 / H-2）
// 顺序：先在本文件上跑出 RED，再改 lib/proxy.mjs 转 GREEN。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { createHash } from 'node:crypto';

import { createPocketProxy, classifyHost, policyHost, isPublicRequest } from '../lib/proxy.mjs';

const PIN = '12345678';
const SK = 'session-key-alpha';

const hashCookie = (pin, sk) => createHash('sha256').update(`${pin}:${sk}`).digest('hex');

/** 假上游：记录是否真的收到 HTTP / WS 请求。 */
async function countingUpstream() {
  const state = { hits: 0, upgrades: 0 };
  const server = createServer((_req, res) => {
    state.hits += 1;
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><head></head><body>upstream</body></html>');
  });
  server.on('upgrade', (_req, socket) => {
    state.upgrades += 1;
    try { socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'); } catch { /* 已断开 */ }
    socket.destroy();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { state, server, port: server.address().port };
}

/** 原始 HTTP 请求：fetch 禁止设置 Host，用 http.request 才能测 Host 分类。 */
function raw(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

/** 裸 WS 握手：只读取状态行，避免依赖 ws 客户端对 401 的解析。 */
function wsStatusLine(port, host) {
  return new Promise((resolve) => {
    const sock = connect(port, '127.0.0.1', () => {
      sock.write(
        `GET /api/events.host HTTP/1.1\r\nHost: ${host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n`
        + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n',
      );
    });
    let buf = '';
    const timer = setTimeout(() => { sock.destroy(); resolve('timeout'); }, 2000);
    sock.on('data', (c) => {
      buf += c.toString('latin1');
      if (buf.includes('\r\n\r\n')) { clearTimeout(timer); sock.destroy(); resolve(buf.split('\r\n')[0]); }
    });
    sock.on('error', () => { clearTimeout(timer); resolve('error'); });
  });
}

// ---------- P0-1：protectedHost 为真但 getToken() 返回 null ----------

test('P0-1：无可用凭据时 API 返回 401，且不转发上游、不进本地短路端点', async () => {
  const up = await countingUpstream();
  let shortcutCalls = 0;
  const sessions = {
    handleRequest: (_req, res) => { shortcutCalls += 1; res.writeHead(200); res.end('secret'); },
  };
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.port },
    auth: { getToken: () => null, isProtected: () => true, sessionKey: SK },
    sessions,
    injectHtml: '',
  });
  try {
    const api = await raw(proxy.port, {
      path: '/api/sessions',
      headers: { Host: 'pocket.example.com', Accept: 'application/json' },
    });
    assert.equal(api.status, 401, '受保护 Host 无凭据 → API 必须 401');
    assert.equal(up.state.hits, 0, '请求不得透传到上游');

    const shortcut = await raw(proxy.port, {
      path: '/__dsh-pocket/sessions',
      headers: { Host: 'pocket.example.com', Accept: 'application/json' },
    });
    assert.equal(shortcut.status, 401, '本地短路端点同样不得放行');
    assert.equal(shortcutCalls, 0, '短路 handler 不得被调用');
    assert.equal(up.state.hits, 0, '短路请求也不得透传到上游');
  } finally {
    await proxy.close();
    await new Promise((r) => up.server.close(r));
  }
});

test('P0-1：无可用凭据时导航返回 503 提示页（不是永远登不上的登录页）', async () => {
  const up = await countingUpstream();
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.port },
    auth: { getToken: () => null, isProtected: () => true, sessionKey: SK },
    injectHtml: '',
  });
  try {
    const r = await raw(proxy.port, {
      path: '/',
      headers: { Host: 'pocket.example.com', Accept: 'text/html' },
    });
    assert.equal(r.status, 503, '没有可接受的凭据 → 导航 503');
    assert.equal(r.headers['x-dsh-pocket-auth'], 'no-credential', '标记拒绝原因');
    assert.match(r.headers['content-type'] ?? '', /text\/html/, '提示页是 HTML');
    assert.equal(r.headers['x-frame-options'], 'DENY', '自生成页面带安全响应头');
    assert.equal(up.state.hits, 0, '导航请求不得透传到上游');
  } finally {
    await proxy.close();
    await new Promise((r) => up.server.close(r));
  }
});

test('P0-1：无可用凭据时 WS 握手 401，上游不建立 upgrade', async () => {
  const up = await countingUpstream();
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.port },
    auth: { getToken: () => null, isProtected: () => true, sessionKey: SK },
    injectHtml: '',
  });
  try {
    const line = await wsStatusLine(proxy.port, 'pocket.example.com');
    assert.equal(line, 'HTTP/1.1 401 Unauthorized', 'WS 未认证直接 401');
    assert.equal(up.state.upgrades, 0, '不得建立上游 WS 连接');
    assert.equal(up.state.hits, 0, '不得转发任何上游请求');
  } finally {
    await proxy.close();
    await new Promise((r) => up.server.close(r));
  }
});

// ---------- H-1：sessionKey 轮换后旧 cookie 阻塞 ?token= 重新种 cookie ----------

test('H-1：?token= 直达时旧 sessionKey 的 cookie 必须被新哈希覆盖', async () => {
  const up = await countingUpstream();
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.port },
    auth: { getToken: () => PIN, isProtected: () => true, sessionKey: SK },
    injectHtml: '',
  });
  try {
    const stale = hashCookie(PIN, 'old-session-key');
    const r = await raw(proxy.port, {
      path: `/?token=${PIN}`,
      headers: {
        Host: 'pocket.example.com',
        Accept: 'text/html',
        Cookie: `dsh_pocket_token=${stale}`,
      },
    });
    const cookies = String(r.headers['set-cookie'] ?? '');
    assert.ok(
      cookies.includes(`dsh_pocket_token=${hashCookie(PIN, SK)}`),
      '种下当前 sessionKey 派生的新 cookie',
    );
    assert.ok(!cookies.includes(stale), '旧哈希 cookie 不再被保留');
  } finally {
    await proxy.close();
    await new Promise((r) => up.server.close(r));
  }
});

test('H-1：已有正确 cookie 时 ?token= 不重复种 cookie', async () => {
  const up = await countingUpstream();
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.port },
    auth: { getToken: () => PIN, isProtected: () => true, sessionKey: SK },
    injectHtml: '',
  });
  try {
    const valid = hashCookie(PIN, SK);
    const r = await raw(proxy.port, {
      path: `/?token=${PIN}`,
      headers: {
        Host: 'pocket.example.com',
        Accept: 'text/html',
        Cookie: `dsh_pocket_token=${valid}`,
      },
    });
    const cookies = String(r.headers['set-cookie'] ?? '');
    assert.ok(!cookies.includes('dsh_pocket_token='), '有效 cookie 不再重复种');
  } finally {
    await proxy.close();
    await new Promise((r) => up.server.close(r));
  }
});

// ---------- H-2：裸 IPv6 公网源不能因 classifyHost 的 ':' 兜底被降级 ----------

test('H-2：policyHost 收紧到裸 IPv6 公网源后仍判 public（只收紧不放松）', async () => {
  const reqFrom = (addr) => ({ socket: { remoteAddress: addr }, headers: {} });
  const substituted = policyHost(reqFrom('2001:db8::1'), '127.0.0.1:3081');
  assert.equal(substituted, '2001:db8::1', '仍用真实源地址替换伪造的本机 Host');
  assert.equal(classifyHost(substituted), 'public', '裸全局 IPv6 不能被 classifyHost 判成本机');
  assert.equal(isPublicRequest(reqFrom('2001:db8::1'), substituted), true, '公网入口判定保持 true');

  // 只收紧不放松：更弱的来源不能把公网 Host 降级
  assert.equal(policyHost(reqFrom('127.0.0.1'), '2001:db8::1'), '2001:db8::1');
  assert.equal(policyHost(reqFrom('192.168.1.9'), '2001:db8::1'), '2001:db8::1');

  // 本机 / 私网 IPv6 语义不变
  assert.equal(classifyHost('::1'), 'loopback');
  assert.equal(classifyHost('[::1]:3081'), 'loopback');
  assert.equal(classifyHost('fd00::5'), 'lan');
  assert.equal(classifyHost('fe80::1%en0'), 'lan');
  assert.equal(classifyHost(''), 'loopback');
});
