// M-6 回归：注册限速不能只在 WS upgrade 检查；同一条连接上的多次 REGISTER 也受限。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

import { TYPE, encodeFrame } from '../lib/relay-protocol.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = 'mid-network-relay-secret-0123456789abcdef';
const PUBLIC_HOST = 'mid.test';
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(port) {
  const deadline = Date.now() + 10_000;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/_relay/health`);
      if (res.ok) return;
    } catch (err) { lastErr = err; }
    await delay(50);
  }
  throw new Error(`relay 没起来: ${lastErr?.message ?? 'timeout'}`);
}

async function startRelay(t) {
  const [busyPort, controlPort] = await Promise.all([freePort(), freePort()]);
  const child = spawn(process.execPath, ['server/relay.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      RELAY_BIND: '127.0.0.1',
      RELAY_PORT_BUSY: String(busyPort),
      RELAY_PORT_CONTROL: String(controlPort),
      RELAY_PUBLIC_HOST: PUBLIC_HOST,
      RELAY_SECRET: SECRET,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = [];
  child.stdout.on('data', (d) => log.push(d.toString()));
  child.stderr.on('data', (d) => log.push(d.toString()));
  t.after(() => child.kill('SIGKILL'));
  await waitForHealth(busyPort);
  return { busyPort, controlPort, log };
}

test('M-6：单条控制连接上的多次 REGISTER 猜测也受 5 次/分钟限速', async (t) => {
  const relay = await startRelay(t);
  const ws = new WebSocket(`ws://127.0.0.1:${relay.controlPort}/_relay/connect`);
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  const closed = new Promise((resolve) => ws.once('close', resolve));
  // 一次 WS 消息里塞入 8 帧：upgrade 只检查一次，帧处理器必须自己复核。
  const frames = Buffer.concat(
    Array.from({ length: 8 }, (_, i) => encodeFrame(TYPE.REGISTER, 0, {
      secret: `guess-${i}`,
      instanceId: 'm6-test',
    })),
  );
  ws.send(frames);
  await Promise.race([closed, delay(3000)]);
  ws.terminate();
  await delay(150); // 让子进程的日志刷新完

  const text = relay.log.join('');
  const badCount = (text.match(/bad registration secret from/g) ?? []).length;
  assert.ok(badCount <= 5, `单连接内最多允许 5 次密钥猜测，实际 ${badCount}`);
  assert.match(text, /registration rate-limited/, '达到阈值后必须记录并终止这条连接');
});
