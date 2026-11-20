// 自生成登录页 / 提示页的安全响应头守卫（安全审计 2026-11-12 §二 低危项）。
// 防 framing / 点击劫持：代理自己生成的 HTML 响应必须带 CSP(frame-ancestors 'none')
// 与 X-Frame-Options: DENY；透传上游的响应绝不能被注入这些头。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';

import { createPocketProxy } from '../../lib/proxy.mjs';

const proxySrc = readFileSync(new URL('../../lib/proxy.mjs', import.meta.url), 'utf8');

function assertSecurityHeaders(res, where) {
  const csp = res.headers['content-security-policy'];
  assert.ok(csp, where + '：缺少 content-security-policy');
  assert.match(csp, /default-src 'none'/, where + '：CSP 必须默认拒绝所有来源');
  assert.match(csp, /style-src[^;]*'unsafe-inline'/, where + '：页面内联样式必须可用');
  assert.match(csp, /script-src[^;]*'unsafe-inline'/, where + '：登录页内联脚本必须可用');
  assert.match(csp, /frame-ancestors 'none'/, where + '：CSP 必须禁止被嵌套');
  assert.equal(res.headers['x-frame-options'], 'DENY', where + '：X-Frame-Options 必须为 DENY');
}

/** 起假上游 + 代理，提供发请求助手；handler 为 null 用默认 200 HTML 上游。 */
async function withProxy(handler, proxyOpts, fn) {
  const up = createServer(handler ?? ((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-upstream-marker': 'html' });
    res.end('<html><body>upstream</body></html>');
  }));
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  let proxy = null;
  try {
    proxy = await createPocketProxy({
      port: 0,
      host: '127.0.0.1',
      upstream: { host: '127.0.0.1', port: up.address().port },
      injectHtml: '',
      ...proxyOpts,
    });
    const req = ({ method = 'GET', path = '/', headers = {}, body = null } = {}) => new Promise((resolve, reject) => {
      const r = httpRequest({
        host: '127.0.0.1',
        port: proxy.port,
        method,
        path,
        headers: { host: 'pocket.test', accept: 'text/html', ...headers },
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        }));
      });
      r.on('error', reject);
      if (body != null) r.write(body);
      r.end();
    });
    await fn({ req, proxy });
  } finally {
    if (proxy) await proxy.close();
    await new Promise((r) => up.close(r));
  }
}

const MAIN = '12345678';
const SESSION_KEY = 'sk-for-header-test';
const authOpts = {
  sessionKey: SESSION_KEY,
  getToken: () => MAIN,
  isProtected: () => true,
};

test('lib/proxy.mjs 单点定义 securityHeaders()，指令齐全', () => {
  assert.match(proxySrc, /function securityHeaders()/, '必须抽 securityHeaders() 作为唯一来源');
  assert.match(proxySrc, /content-security-policy/, '必须下发 CSP');
  assert.match(proxySrc, /default-src 'none'/, 'CSP 默认拒绝所有来源');
  assert.match(proxySrc, /style-src 'unsafe-inline'/, 'CSP 必须允许内联样式');
  assert.match(proxySrc, /script-src 'unsafe-inline'/, 'CSP 必须允许内联脚本');
  assert.match(proxySrc, /frame-ancestors 'none'/, 'CSP 必须禁止被嵌套');
  assert.match(proxySrc, /'x-frame-options': 'DENY'/, '必须下发 X-Frame-Options: DENY');
});

test('四类自生成提示页的响应头都套了 securityHeaders()', () => {
  const generators = [
    'lanDisabledPageHtml',
    'loginPageHtml',
    'handshakeBlockedPageHtml',
    'desktopAccessBlockedPageHtml',
  ];
  for (const gen of generators) {
    const needle = 'res.end(' + gen + '(';
    let from = 0;
    let count = 0;
    while (true) {
      const idx = proxySrc.indexOf(needle, from);
      if (idx < 0) break;
      count += 1;
      const before = proxySrc.slice(Math.max(0, idx - 600), idx);
      assert.match(before, /securityHeaders()/, gen + ' 第 ' + count + ' 处响应的 writeHead 必须带安全头');
      from = idx + needle.length;
    }
    assert.ok(count > 0, '源码应存在 ' + gen + ' 的响应点');
  }
});

test('两处握手过渡页（303 改写 / 401 重试）的响应头都套了 securityHeaders()', () => {
  const needle = 'Buffer.from(handshakePageHtml(';
  let from = 0;
  let count = 0;
  while (true) {
    const idx = proxySrc.indexOf(needle, from);
    if (idx < 0) break;
    count += 1;
    const around = proxySrc.slice(Math.max(0, idx - 600), idx + 800);
    assert.match(around, /securityHeaders()/, '第 ' + count + ' 处握手过渡页必须带安全头');
    from = idx + needle.length;
  }
  assert.ok(count >= 2, '源码应存在两处握手过渡页生成点');
});

test('透传响应头对象不展开 securityHeaders（静态）', () => {
  assert.match(proxySrc, /const outHeaders = { ...proxyRes.headers }/, '注入/压缩分支的头应来自上游');
  assert.match(proxySrc, /const passthroughHeaders = { ...proxyRes.headers }/, '兜底透传的头应来自上游');
  for (const name of ['outHeaders', 'passthroughHeaders']) {
    const re = new RegExp('const ' + name + ' = \{[\s\S]{0,120}securityHeaders\(\)');
    assert.doesNotMatch(proxySrc, re, name + ' 是透传头对象，不能注入安全头');
  }
});

test('未认证 HTML 导航：登录页带 CSP 与 X-Frame-Options', async () => {
  await withProxy(null, { auth: authOpts }, async ({ req }) => {
    const r = await req({ path: '/' });
    assert.equal(r.status, 200, '未认证导航返回登录页');
    assert.match(r.body, /password-protected|访问验证/, '响应体是登录页');
    assertSecurityHeaders(r, '登录页');
  });
});

test('密码错误页（POST /pocket-login）带安全头', async () => {
  await withProxy(null, { auth: authOpts }, async ({ req }) => {
    const r = await req({
      method: 'POST',
      path: '/pocket-login',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'token=00000000',
    });
    assert.equal(r.status, 200, '密码错误返回 200 + 登录页');
    assert.match(r.body, /Wrong PIN|密码错误/, '响应体是密码错误登录页');
    assertSecurityHeaders(r, '密码错误页');
  });
});

test('LAN 访问关闭提示页（403）带安全头', async () => {
  await withProxy(null, { lanAccessEnabled: () => false }, async ({ req }) => {
    const r = await req({ headers: { host: '192.168.1.10' } });
    assert.equal(r.status, 403, '局域网关闭返回 403');
    assert.match(r.body, /局域网访问已关闭/, '响应体是 LAN 关闭提示页');
    assertSecurityHeaders(r, 'LAN 关闭提示页');
  });
});

test('桌面门禁改写提示页（403）带安全头', async () => {
  const gate = (_req, res) => {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'x-upstream-gate': '1' });
    res.end('forbidden');
  };
  await withProxy(gate, {}, async ({ req }) => {
    const r = await req({ path: '/' });
    assert.equal(r.status, 403, '上游 403 forbidden 被改写为提示页');
    assert.match(r.body, /浏览器访问/, '响应体是桌面门禁提示页');
    assertSecurityHeaders(r, '桌面门禁提示页');
  });
});

test('握手过渡页与握手失败提示页（503）都带安全头', async () => {
  const up303 = (_req, res) => {
    res.writeHead(303, { 'content-type': 'text/plain', location: '/', 'set-cookie': 'dsh-auth-main=1; Path=/' });
    res.end();
  };
  await withProxy(up303, { launchToken: () => 'launch-token', handshakeLimit: 1 }, async ({ req }) => {
    const first = await req({ path: '/' });
    assert.equal(first.status, 200, '第一跳 303 改写成 200 过渡页');
    assert.match(first.body, /正在进入/, '响应体是握手过渡页');
    assertSecurityHeaders(first, '握手过渡页');

    const second = await req({ path: '/' });
    assert.equal(second.status, 503, '重试超限返回握手失败提示页');
    assert.match(second.body, /无法完成登录握手/, '响应体是握手失败提示页');
    assertSecurityHeaders(second, '握手失败提示页');
  });
});

test('maybeSeedAuthCookie 包装 writeHead 后，HTML 响应仍带安全头与 set-cookie', async () => {
  const up303 = (_req, res) => {
    res.writeHead(303, { 'content-type': 'text/plain', location: '/', 'set-cookie': 'dsh-auth-main=1; Path=/' });
    res.end();
  };
  await withProxy(up303, { launchToken: () => 'launch-token', auth: authOpts }, async ({ req }) => {
    const r = await req({ path: '/?token=' + MAIN });
    assert.equal(r.status, 200, '正确 ?token= 进入 200 过渡页');
    assert.ok(
      String(r.headers['set-cookie'] ?? '').includes('dsh_pocket_token='),
      'maybeSeedAuthCookie 仍种下登录 cookie',
    );
    assertSecurityHeaders(r, '经 maybeSeedAuthCookie 包装的过渡页');
  });
});

test('透传上游 HTML / JSON / 403 纯文本时不注入安全头', async () => {
  const up = (inReq, res) => {
    const path = new URL(inReq.url, 'http://up').pathname;
    if (path === '/api/x') {
      res.writeHead(200, { 'content-type': 'application/json', 'x-upstream-marker': 'json' });
      res.end('{"ok":true}');
    } else if (path === '/plain403') {
      res.writeHead(403, { 'content-type': 'text/plain', 'x-upstream-marker': 'plain403' });
      res.end('forbidden');
    } else {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-upstream-marker': 'html' });
      res.end('<html><body>upstream</body></html>');
    }
  };
  await withProxy(up, {}, async ({ req }) => {
    const cases = [
      { path: '/', marker: 'html', body: 'upstream', headers: {} },
      { path: '/api/x', marker: 'json', body: '{"ok":true}', headers: {} },
      { path: '/plain403', marker: 'plain403', body: 'forbidden', headers: { accept: 'application/json' } },
    ];
    for (const c of cases) {
      const r = await req({ path: c.path, headers: c.headers });
      assert.equal(r.headers['x-upstream-marker'], c.marker, c.path + '：响应头来自上游');
      assert.ok(r.body.includes(c.body), c.path + '：响应体来自上游');
      assert.equal(r.headers['content-security-policy'], undefined, c.path + '：透传响应不得被注入 CSP');
      assert.equal(r.headers['x-frame-options'], undefined, c.path + '：透传响应不得被注入 X-Frame-Options');
    }
  });
});
