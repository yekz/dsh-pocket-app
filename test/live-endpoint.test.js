// 计数端点的代理层：鉴权、本地短路、不转发上游。
// 与 test/live.test.js 分工：那边测折叠与缓存，这边测「经代理是否仍要密码、是否打到上游」。

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { createHash } from 'node:crypto';

import { createPocketProxy } from '../lib/proxy.mjs';
import { createLiveHub, emptyLive, LIVE_PATH } from '../lib/live.mjs';

function request(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function withProxy(run) {
  let upstreamHits = 0;
  const up = createServer((req, res) => {
    upstreamHits += 1;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html><body>upstream</body></html>');
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));

  const TOKEN = 'abcd1234';
  const SK = 'sk-live';
  const cookieOf = (token) => createHash('sha256').update(`${token}:${SK}`).digest('hex');
  const hub = createLiveHub({
    readLive: async (id) => ({
      ...emptyLive(id),
      available: true,
      todos: { total: 3, pending: 1, inProgress: 1, completed: 1 },
      agents: { total: 2, running: 1 },
    }),
  });
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.address().port },
    auth: { getToken: () => TOKEN, isProtected: () => true, sessionKey: SK },
    live: hub,
  });

  try {
    await run({ port: proxy.port, cookieOf, TOKEN, hits: () => upstreamHits });
  } finally {
    hub.stop();
    await proxy.close();
    await new Promise((r) => up.close(r));
  }
}

const publicHost = { Host: 'abc.trycloudflare.com', Accept: 'application/json' };

test('计数端点：未登录 401，登录后 200 且不转发上游', async () => {
  await withProxy(async ({ port, cookieOf, TOKEN, hits }) => {
    const denied = await request(port, `${LIVE_PATH}?session=session-1`, publicHost);
    assert.equal(denied.status, 401, '底栏计数也属于私人信息，不能白拿');

    const ok = await request(port, `${LIVE_PATH}?session=session-1`, { ...publicHost, Cookie: `dsh_pocket_token=${cookieOf(TOKEN)}` });
    assert.equal(ok.status, 200);
    assert.match(ok.headers['content-type'], /application\/json/);
    const body = JSON.parse(ok.body);
    assert.equal(body.sessionId, 'session-1');
    assert.equal(body.todos.total, 3);
    assert.equal(body.agents.running, 1);
    assert.equal(hits(), 0, '端点必须在插件侧短路，不能打到 dsh web');
  });
});

test('计数端点：没有 session 参数也回 200 空计数，页面不用特判', async () => {
  await withProxy(async ({ port, cookieOf, TOKEN }) => {
    const res = await request(port, LIVE_PATH, { ...publicHost, Cookie: `dsh_pocket_token=${cookieOf(TOKEN)}` });
    assert.equal(res.status, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.sessionId, null);
    assert.equal(body.todos.total, 0);
  });
});
