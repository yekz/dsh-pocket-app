// 直连隧道落脚代理：隧道流量必须带上「这是隧道」的标记，否则手机会被当成电脑自己。
//
// 关键用例是最后一条：伪造这个头不能免密。落脚代理先删客户端自带的副本再写自己的，
// 所以手机自己带一个假标记进来也留不下——这条是这条路的安全底线。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';

import { createTailcatForwarder } from '../lib/tailcat-forwarder.mjs';
import { TAILCAT_VIA_HEADER, VIA_TAILCAT, isPublicRequest, policyHost } from '../lib/proxy.mjs';

/** 起一个上游，把收到的头记下来，回 200。 */
async function withUpstream(run) {
  const seen = [];
  const upstream = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const port = upstream.address().port;
  try {
    await run({ port, seen });
  } finally {
    await new Promise((resolve) => upstream.close(resolve));
  }
}

/** 通过落脚代理发一条请求。 */
function throughForwarder(forwarderPort, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port: forwarderPort, path, method: 'GET', headers },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

test('落脚代理：转给上游并写入隧道标记头', async () => {
  await withUpstream(async ({ port, seen }) => {
    const forwarder = createTailcatForwarder({ upstreamPort: () => port });
    const fport = await forwarder.start();
    assert.ok(fport > 0, '落脚代理必须拿到真实端口（0 会让助手连不上）');
    try {
      const res = await throughForwarder(fport, '/api/mobile/v1/health');
      assert.equal(res.status, 200);
      assert.equal(seen.length, 1);
      assert.equal(seen[0].headers[TAILCAT_VIA_HEADER], VIA_TAILCAT, '上游必须看到隧道标记');
    } finally {
      forwarder.close();
    }
  });
});

test('落脚代理：客户端自带的标记会被删掉再覆盖，不能自己声明是本机', async () => {
  await withUpstream(async ({ port, seen }) => {
    const forwarder = createTailcatForwarder({ upstreamPort: () => port });
    const fport = await forwarder.start();
    try {
      // 手机带一个假的「我不是隧道」进来：大小写混写、还给两份
      await throughForwarder(fport, '/x', {
        [TAILCAT_VIA_HEADER]: 'nope',
        'X-DSH-Pocket-Tailcat': 'nope',
      });
      const values = Object.entries(seen[0].headers)
        .filter(([key]) => key.toLowerCase() === TAILCAT_VIA_HEADER)
        .map(([, value]) => value);
      assert.deepEqual(values, [VIA_TAILCAT], '只剩代理自己写的那一份');
    } finally {
      forwarder.close();
    }
  });
});

test('落脚代理：保留手机端原始 Host，只有完全没有 Host 才回退本地上游', async () => {
  await withUpstream(async ({ port, seen }) => {
    const forwarder = createTailcatForwarder({ upstreamPort: () => port });
    const fport = await forwarder.start();
    try {
      await throughForwarder(fport, '/x', { host: 'pocket.example.com' });
      assert.equal(seen[0].headers.host, 'pocket.example.com', '代理按 Host 判定归属，不能被改写');

      // HTTP/1.0 才允许不带 Host（HTTP/1.1 缺 Host 会被 Node 直接 400）。
      await new Promise((resolve, reject) => {
        const socket = net.connect({ host: '127.0.0.1', port: fport }, () => {
          socket.write('GET /y HTTP/1.0\r\n\r\n');
        });
        socket.on('data', () => {});
        socket.on('end', resolve);
        socket.on('error', reject);
      });
      assert.equal(seen[1].headers.host, `127.0.0.1:${port}`, '没给 Host 才回退到上游');
    } finally {
      forwarder.close();
    }
  });
});

test('落脚代理：带标记的请求按公网入口判定，伪造 Host 收紧不了', () => {
  // 助手转进来的真实形态：源地址回环、Host 被写成 127.0.0.1
  const req = {
    headers: { [TAILCAT_VIA_HEADER]: VIA_TAILCAT, host: '127.0.0.1:3081' },
    socket: { remoteAddress: '127.0.0.1' },
  };
  assert.equal(isPublicRequest(req, req.headers.host), true, '隧道流量必须按公网处理');
  // policyHost 也要收紧：返回一个被判成公网的 Host，后续 isProtected 才会要密码
  assert.notEqual(policyHost(req, req.headers.host), '127.0.0.1:3081', '不能把伪造的 loopback Host 原样放行');
});

test('落脚代理：没有标记的回环请求仍按本机处理（电脑自己的浏览器不受影响）', () => {
  const req = { headers: { host: '127.0.0.1:3081' }, socket: { remoteAddress: '127.0.0.1' } };
  assert.equal(isPublicRequest(req, req.headers.host), false);
  assert.equal(policyHost(req, req.headers.host), '127.0.0.1:3081');
});

test('落脚代理：close 之后端口归零，再 start 重新拿一个', async () => {
  await withUpstream(async ({ port }) => {
    const forwarder = createTailcatForwarder({ upstreamPort: () => port });
    const first = await forwarder.start();
    forwarder.close();
    assert.equal(forwarder.port(), 0);
    const second = await forwarder.start();
    assert.ok(second > 0, '重开必须再拿到端口');
    forwarder.close();
  });
});
