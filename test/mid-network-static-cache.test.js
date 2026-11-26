// M-3 回归：带哈希的静态资源 404/500 不得被标成 immutable。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { createPocketProxy } from '../lib/proxy.mjs';

const ASSET = '/assets/index-A1B2C3D4.js';

async function withUpstream(handler, fn) {
  const up = createServer(handler);
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.address().port },
    injectHtml: '',
  });
  try {
    await fn(`http://127.0.0.1:${proxy.port}`);
  } finally {
    await proxy.close();
    up.closeAllConnections?.();
    await new Promise((r) => up.close(r));
  }
}

/** 上游给长缓存（模拟静态文件服务器），让 frozenStaticCache 有可改写入口。 */
function upstreamRespond(status) {
  return (_req, res) => {
    res.writeHead(status, {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'max-age=3600',
    });
    res.end('error');
  };
}

async function cacheControlFor(status) {
  let header = '';
  await withUpstream(upstreamRespond(status), async (base) => {
    // identity：绕过代理的流式压缩分支，确保走到 passthrough + frozenStaticCache。
    const res = await fetch(base + ASSET, { headers: { 'accept-encoding': 'identity' } });
    assert.equal(res.status, status, `上游状态必须是 ${status}`);
    header = res.headers.get('cache-control') ?? '';
  });
  return header;
}

test('M-3：404 的哈希资源响应不得被标记 immutable', async () => {
  const cc = await cacheControlFor(404);
  assert.doesNotMatch(cc, /immutable/, `404 响应不得 immutable，实际 cache-control="${cc}"`);
});

test('M-3：500 的哈希资源响应不得被标记 immutable', async () => {
  const cc = await cacheControlFor(500);
  assert.doesNotMatch(cc, /immutable/, `500 响应不得 immutable，实际 cache-control="${cc}"`);
});

test('M-3：200 的哈希资源仍然可以 immutable（不误伤正常长缓存）', async () => {
  const cc = await cacheControlFor(200);
  assert.match(cc, /immutable/, `200 响应应保留 immutable，实际 cache-control="${cc}"`);
});
