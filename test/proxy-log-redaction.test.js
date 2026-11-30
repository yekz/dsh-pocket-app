// 代理访问日志不得记录 query：App 每个请求都带 ?token=<PIN>，
// 打印 req.url 原文会把 PIN 写进 pocket 日志。
//
// 钉住：日志只保留 pathname；任何日志行都不含 token= 与 PIN 原文。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';

import { createPocketProxy } from '../lib/proxy.mjs';

const PIN = '12345678';
const HOST = 'abc.trycloudflare.com';

/** 收集 log 行：代理同时用 log(...) 与 log.warn(...) 两种调用形态。 */
function collectLog() {
  const lines = [];
  const log = (msg) => { lines.push(String(msg)); };
  log.warn = (msg) => { lines.push(String(msg)); };
  return { lines, log };
}

function request(port, urlPath, headers) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path: urlPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.setTimeout(5000, () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
    req.end();
  });
}

function authConfig() {
  return { sessionKey: 'session-key-for-test', getToken: () => PIN, getAltTokens: () => [], isProtected: () => true };
}

test('上游响应日志只记 pathname：?token= 与 PIN 不落日志', async () => {
  const seen = [];
  const up = createServer((req, res) => {
    seen.push(req.url);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const { lines, log } = collectLog();
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.address().port },
    injectHtml: '',
    auth: authConfig(),
    log,
  });
  try {
    const res = await request(proxy.port, `/api/sessions?token=${PIN}&foo=bar`, { Host: HOST, accept: 'application/json' });
    assert.equal(res.status, 200, '带正确 PIN 的 API 请求必须转发到上游');
    assert.ok(seen[0].includes(`token=${PIN}`), 'token 仍要透传给上游（本次只改日志）');
    const text = lines.join('\n');
    assert.ok(lines.some((l) => l.includes('GET /api/sessions')), '日志仍保留 pathname 便于排障');
    assert.equal(text.includes('token='), false, `日志不得出现 query 原文：${text}`);
    assert.equal(text.includes(PIN), false, `日志不得出现 PIN 原文：${text}`);
  } finally {
    await proxy.close();
    up.closeAllConnections?.();
    await new Promise((r) => up.close(r));
  }
});

test('上游超时重发日志只记 pathname：?token= 与 PIN 不落日志', async () => {
  // 上游永不回响应头：代理会记一条「未给响应头，重发一次」。
  const up = createServer((_req, _res) => {});
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const { lines, log } = collectLog();
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.address().port },
    injectHtml: '',
    auth: authConfig(),
    log,
    upstreamHeaderTimeoutMs: 100,
  });
  try {
    const res = await request(proxy.port, `/api/events.mux?token=${PIN}`, { Host: HOST, accept: 'application/json' });
    assert.equal(res.status, 502, '重发仍无响应头时回 502');
    const text = lines.join('\n');
    assert.ok(lines.some((l) => l.includes('未给响应头')), '超时重发必须留下日志');
    assert.equal(text.includes('token='), false, `日志不得出现 query 原文：${text}`);
    assert.equal(text.includes(PIN), false, `日志不得出现 PIN 原文：${text}`);
  } finally {
    await proxy.close();
    up.closeAllConnections?.();
    await new Promise((r) => up.close(r));
  }
});
