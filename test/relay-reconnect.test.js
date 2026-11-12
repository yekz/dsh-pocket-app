// 中转重启后隧道客户端必须自己连回来。
// 曾经的真实 bug：重连定时器被 unref()，socket 关掉后事件循环空了，进程直接退出，
// 日志停在 "tunnel socket closed" —— 手机上表现为「用一次就行，服务器重启/升级后再也连不上」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const RELAY = join(ROOT, 'server', 'relay.mjs');
const SECRET = 'x'.repeat(40);
const PUBLIC_HOST = 'reconnect.test:8443';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function freePort() {
  return await new Promise((resolve) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function startRelay(busyPort, controlPort) {
  const child = spawn(process.execPath, [RELAY], {
    cwd: ROOT,
    env: {
      ...process.env,
      RELAY_SECRET: SECRET,
      RELAY_PUBLIC_HOST: PUBLIC_HOST,
      RELAY_BIND: '127.0.0.1',
      RELAY_PORT_BUSY: String(busyPort),
      RELAY_PORT_CONTROL: String(controlPort),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ready = new Promise((resolve, reject) => {
    const onData = (buf) => {
      if (String(buf).includes('control port listening')) resolve();
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    setTimeout(() => reject(new Error('relay did not start in time')), 8000);
  });
  return { child, ready };
}

async function health(busyPort) {
  const res = await fetch(`http://127.0.0.1:${busyPort}/_relay/health`, {
    headers: { host: PUBLIC_HOST },
  });
  return await res.json();
}

test('中转重启后隧道自动重连', { timeout: 30_000 }, async (t) => {
  const busyPort = await freePort();
  const controlPort = await freePort();

  let relay = startRelay(busyPort, controlPort);
  await relay.ready;
  t.after(() => {
    try { relay.child.kill('SIGKILL'); } catch { /* 忽略 */ }
  });

  const { startRelayTunnel } = await import('../lib/relay-client.mjs');
  const previous = await freePort();
  const upstream = spawn(process.execPath, ['-e', `
    const http = require('node:http');
    http.createServer((req, res) => { res.writeHead(200); res.end('ok'); }).listen(${previous}, '127.0.0.1');
  `], { stdio: 'ignore' });
  t.after(() => { try { upstream.kill('SIGKILL'); } catch { /* 忽略 */ } });
  await delay(300);

  const tunnel = await startRelayTunnel({
    url: `ws://127.0.0.1:${controlPort}/_relay/connect`,
    secret: SECRET,
    instanceId: 'reconnect001',
    name: 'test',
    port: previous,
  });
  t.after(() => tunnel.kill());

  assert.equal((await health(busyPort)).tunnels.length, 1);

  // 重启中转：旧进程退出（隧道收到 1001），新进程在同端口起来
  relay.child.kill('SIGTERM');
  await delay(500);
  relay = startRelay(busyPort, controlPort);
  await relay.ready;

  // 重连是异步的（退避 0.8–1.2s 起），给它几秒
  let tunnels = [];
  for (let i = 0; i < 40; i += 1) {
    await delay(250);
    tunnels = (await health(busyPort)).tunnels;
    if (tunnels.length === 1) break;
  }
  assert.equal(tunnels.length, 1, '中转重启后隧道应自动重连');
  assert.equal(tunnels[0].instanceId, 'reconnect001');
});
