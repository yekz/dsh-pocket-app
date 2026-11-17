// 方案 A：tailcat enroll 的本地短路端点（走代理 ?token= 鉴权，绕开 webServer 的 cookie 栅栏）。
// Rust 端只带 ?token=<PIN> 调它，401 根因见 docs/方案 与会话记录。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';

import { createTailcatEnrollEndpoint } from '../lib/tailcat-enroll-endpoint.mjs';
import { createPocketProxy } from '../lib/proxy.mjs';

const KEY = 'nodekey:' + 'a'.repeat(64);
const KEY2 = 'nodekey:' + 'b'.repeat(64);
const TOKEN = '87654321';

async function fakeUpstream() {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('up');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return server;
}

function post(port, path, body, extra = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const headers = {
      host: '192.168.1.50:3081',
      'content-type': 'application/json',
      ...(data ? { 'content-length': Buffer.byteLength(data) } : {}),
      ...extra,
    };
    const req = httpRequest({ host: '127.0.0.1', port, path, method: 'POST', headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch { /* 非 JSON 原样返回 */ }
        resolve({ status: res.statusCode, json, raw });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function listenEndpoint(enroll) {
  const endpoint = createTailcatEnrollEndpoint({ enroll });
  const server = createServer((req, res) => endpoint.handleRequest(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, close: () => new Promise((r) => server.close(r)) };
}

test('本地端点：合法 nodekey 换回 tc 地址，响应格式匹配 Rust 读取', async () => {
  let seen = null;
  const { port, close } = await listenEndpoint(async (key) => {
    seen = key;
    return { address: 'tc://abc123', port: 48941 };
  });
  try {
    const r = await post(port, '/__dsh-pocket/tailcat-enroll', { nodekey: KEY });
    assert.equal(r.status, 200);
    assert.equal(seen, KEY, 'nodekey 原样传给 enroll');
    assert.equal(r.json.ok, true);
    assert.equal(r.json.value.address, 'tc://abc123');
    assert.equal(r.json.value.port, 48941);
  } finally { await close(); }
});

test('本地端点：非法 nodekey 拒绝且不调用 enroll', async () => {
  let called = false;
  const { port, close } = await listenEndpoint(async () => { called = true; return null; });
  try {
    const r = await post(port, '/__dsh-pocket/tailcat-enroll', { nodekey: 'not-a-nodekey' });
    assert.equal(r.status, 400);
    assert.equal(called, false, '非法输入不得触达助手');
    assert.equal(r.json.ok, false);
  } finally { await close(); }
});

test('本地端点：助手未就绪（enroll 回 null）回 ok:false，不抛异常', async () => {
  const { port, close } = await listenEndpoint(async () => null);
  try {
    const r = await post(port, '/__dsh-pocket/tailcat-enroll', { nodekey: KEY2 });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, false);
  } finally { await close(); }
});

test('代理：?token= 正确放行并返回地址，错误 token 被 401 挡回', async () => {
  const up = await fakeUpstream();
  const endpoint = createTailcatEnrollEndpoint({ enroll: async () => ({ address: 'tc://via-proxy', port: 48941 }) });
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.address().port },
    auth: { getToken: () => TOKEN, isProtected: () => true, sessionKey: 'sk-test' },
    tailcatEnroll: endpoint,
  });
  try {
    const good = await post(proxy.port, `/__dsh-pocket/tailcat-enroll?token=${TOKEN}`, { nodekey: KEY });
    assert.equal(good.status, 200, '正确 PIN 走短路，不转发上游');
    assert.equal(good.json.value.address, 'tc://via-proxy');

    const bad = await post(proxy.port, '/__dsh-pocket/tailcat-enroll?token=wrongpin', { nodekey: KEY });
    assert.equal(bad.status, 401, '错误 PIN 被统一认证挡回');
  } finally {
    await proxy.close();
    await new Promise((r) => up.close(r));
  }
});
