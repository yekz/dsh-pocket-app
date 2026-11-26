// M-4 回归：401 HTML 重试请求必须有与主请求同样的响应头超时和清理。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { createPocketProxy } from '../lib/proxy.mjs';

test('M-4：401 重试请求挂住不给响应头时回 502，并带超时标记', async () => {
  let hits = 0;
  const up = createServer((_req, res) => {
    hits += 1;
    if (hits === 1) {
      res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('unauthorized');
      return;
    }
    // 第二次请求（丢掉过期 cookie、补 launch token 的重试）：故意不回响应头。
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.address().port },
    injectHtml: '',
    launchToken: () => 'launch-token',
    upstreamHeaderTimeoutMs: 200,
  });
  try {
    const res = await fetch(`http://127.0.0.1:${proxy.port}/`, {
      headers: { accept: 'text/html' },
      redirect: 'manual',
      signal: AbortSignal.timeout(2000),
    });
    assert.equal(hits, 2, '上游必须真的收到重试请求');
    assert.equal(res.status, 502, '重试无响应头必须立刻回 502，不能把浏览器挂住');
    assert.equal(res.headers.get('x-dsh-pocket-upstream-header-timeout'), '1', '超时标记与主请求一致');
    assert.match(await res.text(), /重试|上游|timeout/i, '错误体说明原因');
  } finally {
    await proxy.close();
    up.closeAllConnections?.();
    await new Promise((r) => up.close(r));
  }
});
