// tailcat 登录限速身份回归测试：
//   1) 落脚代理剥掉客户端自带的 cf-* 头，换上服务端派生的配对身份头；
//   2) 代理只在带隧道标记时采信这个身份头，伪造 cf-connecting-ip 不能换桶；
//   3) N 台已配对设备共用一个桶时，失败阈值按 N 放大，一台设备的失败不锁死其他设备。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';

import { createTailcatForwarder } from '../lib/tailcat-forwarder.mjs';
import { TAILCAT_VIA_HEADER, VIA_TAILCAT, clientIp, createPocketProxy, isPublicRequest } from '../lib/proxy.mjs';

const IDENTITY_HEADER = 'x-dsh-pocket-tailcat-client';
const IDENTITY_A = 'tc1.1111111111111111.1';
const IDENTITY_B = 'tc1.2222222222222222.2';

/** 取一个非回环的本机 IPv4，用它让连接真的从局域网地址进来。 */
function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item.family === 'IPv4' && !item.internal) return item.address;
    }
  }
  throw new Error('本机没有非回环 IPv4，无法模拟局域网来源');
}

/** 起一个上游，把收到的头记下来，回 200。 */
async function withUpstream(run) {
  const seen = [];
  const upstream = http.createServer((req, res) => {
    seen.push({ headers: req.headers });
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  try {
    await run({ port: upstream.address().port, seen });
  } finally {
    await new Promise((resolve) => upstream.close(resolve));
  }
}

function throughForwarder(port, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: '/x', method: 'GET', headers }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
}

test('落脚代理：客户端自带的 cf-* 头全部剥掉，不能逐次换身份', async () => {
  await withUpstream(async ({ port, seen }) => {
    const forwarder = createTailcatForwarder({ upstreamPort: () => port });
    const fport = await forwarder.start();
    try {
      await throughForwarder(fport, {
        'cf-connecting-ip': '1.2.3.4',
        'cf-ray': 'abc',
        'cf-ipcountry': 'CN',
        'CF-Connecting-IP': '5.6.7.8',
      });
      const cfKeys = Object.keys(seen[0].headers).filter((key) => key.toLowerCase().startsWith('cf-'));
      assert.deepEqual(cfKeys, [], '隧道请求里不该留下任何客户端 cf-* 头');
    } finally {
      forwarder.close();
    }
  });
});

test('落脚代理：写入服务端派生的身份头，覆盖客户端自带的副本', async () => {
  await withUpstream(async ({ port, seen }) => {
    const forwarder = createTailcatForwarder({ upstreamPort: () => port, tailcatIdentity: () => IDENTITY_A });
    const fport = await forwarder.start();
    try {
      await throughForwarder(fport, { [IDENTITY_HEADER]: 'tc1.ffffffffffffffff.9' });
      const values = Object.keys(seen[0].headers)
        .filter((key) => key.toLowerCase() === IDENTITY_HEADER)
        .map((key) => seen[0].headers[key]);
      assert.deepEqual(values, [IDENTITY_A], '只剩服务端写入的那一份身份');
    } finally {
      forwarder.close();
    }
  });
});

test('clientIp：tailcat 限速键取配对身份，忽略伪造的 cf-connecting-ip', () => {
  const request = (cfIp) => ({
    headers: { [TAILCAT_VIA_HEADER]: VIA_TAILCAT, [IDENTITY_HEADER]: IDENTITY_A, 'cf-connecting-ip': cfIp },
    socket: { remoteAddress: '127.0.0.1' },
  });
  assert.equal(clientIp(request('1.2.3.4')), clientIp(request('5.6.7.8')), '换 cf 头不能换限速桶');
});

test('login 限速：tailcat 逐次伪造 cf-connecting-ip 仍共用桶并被锁', async () => {
  const up = http.createServer((_req, res) => res.end('ok'));
  await new Promise((resolve) => up.listen(0, '127.0.0.1', resolve));
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.address().port },
    auth: { getToken: () => '12345678', isProtected: () => true },
    rateLimit: { windowMs: 60_000, maxFailures: 3, lockMs: 60_000, globalMaxFailures: 100, globalLockMs: 60_000 },
  });
  const login = (index) => new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: proxy.port,
      method: 'POST',
      path: '/pocket-login',
      headers: {
        host: 'abc.pocket.example.com',
        'content-type': 'application/x-www-form-urlencoded',
        [TAILCAT_VIA_HEADER]: VIA_TAILCAT,
        [IDENTITY_HEADER]: IDENTITY_A,
        'cf-connecting-ip': `10.9.0.${index + 1}`,
      },
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end('token=00000000');
  });
  try {
    for (let i = 0; i < 3; i += 1) assert.equal(await login(i), 200, `第 ${i + 1} 次失败返回登录页`);
    assert.equal(await login(3), 429, '第 4 次请求被锁，换 cf 头无效');
  } finally {
    await proxy.close();
    await new Promise((resolve) => up.close(resolve));
  }
});

test('login 限速：N 台配对设备共桶时阈值按 N 放大，一台设备失败不锁死其他设备', async () => {
  const up = http.createServer((_req, res) => res.end('ok'));
  await new Promise((resolve) => up.listen(0, '127.0.0.1', resolve));
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.address().port },
    auth: { getToken: () => '12345678', isProtected: () => true },
    rateLimit: { windowMs: 60_000, maxFailures: 3, lockMs: 60_000, globalMaxFailures: 100, globalLockMs: 60_000 },
  });
  const login = (index) => new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: proxy.port,
      method: 'POST',
      path: '/pocket-login',
      headers: {
        host: 'abc.pocket.example.com',
        'content-type': 'application/x-www-form-urlencoded',
        [TAILCAT_VIA_HEADER]: VIA_TAILCAT,
        [IDENTITY_HEADER]: IDENTITY_B,
        'cf-connecting-ip': `10.8.0.${index + 1}`,
      },
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end('token=00000000');
  });
  try {
    for (let i = 0; i < 5; i += 1) {
      assert.equal(await login(i), 200, `两台配对设备时第 ${i + 1} 次失败不该锁死其他设备`);
    }
    assert.equal(await login(5), 200, '第 6 次失败才触发放大后的阈值');
    assert.equal(await login(6), 429, '累计 6 次失败后新请求被锁');
  } finally {
    await proxy.close();
    await new Promise((resolve) => up.close(resolve));
  }
});

test('isPublicRequest：tailcat 身份头本身不是公网信号', () => {
  const req = {
    headers: { host: '127.0.0.1:3081', [IDENTITY_HEADER]: IDENTITY_A },
    socket: { remoteAddress: '192.168.1.7' },
  };
  assert.equal(isPublicRequest(req, '127.0.0.1:3081'), false, '身份头只用于限速计数，不改变公网判定');
});

test('clientIp：非回环来源的 tailcat 标记与身份头一律忽略', () => {
  const request = (hash) => ({
    headers: { [TAILCAT_VIA_HEADER]: VIA_TAILCAT, [IDENTITY_HEADER]: `tc1.${hash}.1`, 'cf-connecting-ip': '1.2.3.4' },
    socket: { remoteAddress: '192.168.1.7' },
  });
  assert.equal(clientIp(request('1111111111111111')), '192.168.1.7', '局域网来源回落到 socket 地址');
  assert.equal(clientIp(request('2222222222222222')), '192.168.1.7', '换身份头不能换局域网限速桶');
});

test('isPublicRequest：局域网来源伪造的 tailcat 标记不算公网信号', () => {
  const req = {
    headers: { host: '127.0.0.1:3081', [TAILCAT_VIA_HEADER]: VIA_TAILCAT },
    socket: { remoteAddress: '192.168.1.7' },
  };
  assert.equal(isPublicRequest(req, '127.0.0.1:3081'), false, '只有回环来源的标记头才可信');
});

test('login 限速：局域网来源伪造 tailcat 标记与身份头不能换桶，5 次失败后被锁', async () => {
  const up = http.createServer((_req, res) => res.end('ok'));
  // Windows 上本机临时端口偶发 EADDRNOTAVAIL，重试几次再放弃。
  for (let attempt = 0; ; attempt += 1) {
    try {
      await new Promise((resolve, reject) => {
        const onError = (err) => { up.removeListener('listening', onListen); reject(err); };
        const onListen = () => { up.removeListener('error', onError); resolve(); };
        up.once('error', onError);
        up.once('listening', onListen);
        up.listen(0, '127.0.0.1');
      });
      break;
    } catch (err) {
      if (attempt >= 3 || err?.code !== 'EADDRNOTAVAIL') throw err;
    }
  }
  const lan = lanAddress();
  // 代理绑到局域网地址，客户端也从该地址进出；Windows 不允许 localAddress 跨网段连 127.0.0.1。
  const proxy = await createPocketProxy({
    port: 0,
    host: lan,
    upstream: { host: '127.0.0.1', port: up.address().port },
    auth: { getToken: () => '12345678', isProtected: () => true },
    rateLimit: { windowMs: 60_000, maxFailures: 5, lockMs: 60_000, globalMaxFailures: 100, globalLockMs: 60_000 },
  });
  const login = (index) => new Promise((resolve, reject) => {
    const req = http.request({
      host: lan,
      port: proxy.port,
      localAddress: lan,
      method: 'POST',
      path: '/pocket-login',
      headers: {
        host: 'abc.pocket.example.com',
        'content-type': 'application/x-www-form-urlencoded',
        [TAILCAT_VIA_HEADER]: VIA_TAILCAT,
        [IDENTITY_HEADER]: `tc1.${String(index).repeat(16)}.1`,
        'cf-connecting-ip': `10.7.0.${index + 1}`,
      },
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end('token=00000000');
  });
  try {
    for (let i = 1; i <= 5; i += 1) {
      assert.equal(await login(i), 200, `局域网来源第 ${i} 次失败返回登录页`);
    }
    assert.equal(await login(6), 429, '换标记与身份头不能绕过局域网来源的单桶锁定');
  } finally {
    await proxy.close();
    await new Promise((resolve) => up.close(resolve));
  }
});
