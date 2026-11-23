// DSH 启动 token 的新旧取法。
// 新版 DSH 把 Token 登录搬进 provider，Connection 已无 authenticatedUrl；
// 这里钉住 pocket 必须经 webserver/entry-url 拿到 token，且旧版不能回归。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { dshLaunchTokenOf } from '../lib/dsh-launch-token.mjs';
import { createPocketProxy } from '../lib/proxy.mjs';

function newCtx(token, expectedBase = 'http://127.0.0.1:3080') {
  return {
    webServer: { name: 'webServer' },
    emit(subject, event, base, entries) {
      assert.equal(subject, this.webServer, '事件必须以 webServer 为 subject');
      assert.equal(event, 'webserver/entry-url', '事件名必须是新版 DSH 的入口事件');
      assert.equal(base, expectedBase, '入口基址指向本机 dsh web 端口');
      entries.push({ label: 'dsh web', url: `${base}?token=${token}`, open: true });
    },
  };
}

test('新版 DSH：从 webserver/entry-url 的入口 URL 取到启动 token', () => {
  assert.equal(dshLaunchTokenOf(newCtx('launch-from-provider'), 3080), 'launch-from-provider');
});

test('新版 DSH：入口 URL 带多余 token 参数时不采信', () => {
  const ctx = newCtx('good');
  ctx.emit = (_s, _e, base, entries) => {
    entries.push({ label: 'dsh web', url: `${base}?token=good&token=extra` });
  };
  assert.equal(dshLaunchTokenOf(ctx, 3080), '');
});

test('旧版 DSH：没有 entry-url 监听时回退 authenticatedUrl', () => {
  const ctx = {
    webServer: {},
    emit() {},
    connection: {
      authenticatedUrl(base) {
        return `${base}?token=legacy-token`;
      },
    },
  };
  assert.equal(dshLaunchTokenOf(ctx, 3080), 'legacy-token');
});

test('emit 抛错时回退 authenticatedUrl，不把异常冒泡', () => {
  const ctx = {
    webServer: {},
    emit() { throw new Error('isolation mismatch'); },
    connection: {
      authenticatedUrl(base) { return `${base}?token=legacy-after-error`; },
    },
  };
  assert.equal(dshLaunchTokenOf(ctx, 3080), 'legacy-after-error');
});

test('两路都拿不到 token 时返回空串', () => {
  const ctx = { webServer: {}, emit() {}, connection: {} };
  assert.equal(dshLaunchTokenOf(ctx, 3080), '');
});

test('新版取法端到端：entry-url 的 token 经代理握手换到 DSH 首页', async () => {
  const TOKEN = 'provider-launch-token';
  const seen = [];
  const upstream = createServer((req, res) => {
    seen.push(req.url);
    const u = new URL(req.url ?? '/', 'http://x');
    if (u.pathname === '/' && u.searchParams.get('token') === TOKEN) {
      res.writeHead(303, {
        location: '/',
        'set-cookie': 'dsh-auth-abc=1; Path=/; HttpOnly; SameSite=Strict',
      });
      res.end();
      return;
    }
    if (String(req.headers.cookie ?? '').includes('dsh-auth-')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<html><body>index</body></html>');
      return;
    }
    // 新版 DSH 的匿名登录页：401。出现在这里说明启动 token 没补上。
    res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' });
    res.end('连接到此 Host / 输入登录令牌或链接');
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));

  const ctx = newCtx(TOKEN, `http://127.0.0.1:${upstream.address().port}`);
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: upstream.address().port },
    injectHtml: '',
    launchToken: () => dshLaunchTokenOf(ctx, upstream.address().port),
  });
  try {
    const base = `http://127.0.0.1:${proxy.port}`;
    const first = await fetch(`${base}/`, {
      redirect: 'manual',
      headers: { host: '192.168.1.50:3081' },
    });
    assert.equal(first.status, 200, '首屏是 200 握手过渡页，不是 401 登录页');
    assert.equal(first.headers.get('x-dsh-pocket-handshake'), 'transition');
    assert.ok(seen.some((u) => u.includes(`token=${TOKEN}`)), '上游确实收到了 provider 给的 token');
    const page = await first.text();
    assert.doesNotMatch(page, /连接到此 Host/, '过渡页不含 DSH 匿名登录页');

    const second = await fetch(`${base}/`, {
      redirect: 'manual',
      headers: { host: '192.168.1.50:3081', cookie: 'dsh-auth-abc=1' },
    });
    assert.equal(second.status, 200);
    assert.match(await second.text(), /index/, '带 cookie 后拿到 DSH 首页');
  } finally {
    await proxy.close();
    await new Promise((r) => upstream.close(r));
  }
});
