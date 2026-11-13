// 代理层的会话快照端点：鉴权、本地短路、SSE 响应头。
// 与 test/sessions-hub.test.js 分工：那边测数据与推送节奏，这边测「经代理是否仍要密码、是否转发上游」。

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { createHash } from 'node:crypto';

import { createPocketProxy } from '../lib/proxy.mjs';
import { createSessionsHub, SESSIONS_PATH, SESSIONS_STREAM_PATH } from '../lib/sessions.mjs';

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
  const SK = 'sk-sessions';
  const cookieOf = (token) => createHash('sha256').update(`${token}:${SK}`).digest('hex');
  const hub = createSessionsHub({
    now: () => 1_800_000_000_000,
    listSummaries: async () => [{ sessionId: 'session-1', updatedAt: 1_799_999_000_000, running: false, blank: false, agentAvailable: true, cwd: '/w' }],
    listWorkspaces: () => [{ id: 'w', title: 'W', path: '/w', status: 'ok' }],
    archivedIds: () => [],
    pinnedIds: () => [],
  });
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.address().port },
    auth: { getToken: () => TOKEN, isProtected: () => true, sessionKey: SK },
    sessions: hub,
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

test('会话快照端点：未登录 401，登录后 200 且不转发上游', async () => {
  await withProxy(async ({ port, cookieOf, TOKEN, hits }) => {
    const denied = await request(port, SESSIONS_PATH, publicHost);
    assert.equal(denied.status, 401, '抽屉端点不能白拿别人的工作区列表');

    const ok = await request(port, SESSIONS_PATH, { ...publicHost, Cookie: `dsh_pocket_token=${cookieOf(TOKEN)}` });
    assert.equal(ok.status, 200);
    assert.match(ok.headers['content-type'], /application\/json/);
    assert.equal(JSON.parse(ok.body).workspaces[0].sessions[0].id, 'session-1');
    assert.equal(hits(), 0, '本地端点不该转发上游');
  });
});

test('会话流端点：未登录 401，登录后是 text/event-stream 并立即给 snapshot', async () => {
  await withProxy(async ({ port, cookieOf, TOKEN, hits }) => {
    const denied = await request(port, SESSIONS_STREAM_PATH, publicHost);
    assert.equal(denied.status, 401);

    // SSE 是长连接：拿到首帧就主动断开，不等待连接结束。
    const body = await new Promise((resolve, reject) => {
      const req = httpRequest(
        { host: '127.0.0.1', port, path: SESSIONS_STREAM_PATH, headers: { ...publicHost, Cookie: `dsh_pocket_token=${cookieOf(TOKEN)}` } },
        (res) => {
          assert.equal(res.statusCode, 200);
          assert.match(res.headers['content-type'], /text\/event-stream/);
          let seen = '';
          res.on('data', (chunk) => {
            seen += chunk.toString('utf8');
            if (seen.includes('event: snapshot')) {
              req.destroy();
              resolve(seen);
            }
          });
        },
      );
      req.on('error', (err) => {
        if (err.code === 'ECONNRESET') return;
        reject(err);
      });
      req.end();
    });

    assert.match(body, /event: snapshot/);
    assert.match(body, /session-1/);
    assert.equal(hits(), 0);
  });
});
