import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { apply } from '../lib/index.js';
import { POCKET_ENDPOINTS } from '../client/api.js';
import { setRelayUrl, setRelaySecret } from '../lib/settings.mjs';

async function waitFor(check, message) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await setTimeout(10);
  }
  assert.fail(message);
}

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pocket-entry-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  const disposers = [];
  t.after(async () => {
    for (const dispose of disposers.reverse()) await dispose();
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    await rm(dir, { recursive: true, force: true });
  });
  let starts = 0;
  let restores = 0;
  const originalInfo = console.info;
  t.mock.method(console, 'info', (message, ...args) => {
    if (message.includes('public tunnel auto-restored')) restores += 1;
    originalInfo(message, ...args);
  });
  const marker = (home = dir) => join(home, 'dsh-pocket', 'tunnel-auto.json');
  const hasMarker = async (home) => /"at"\s*:/.test(await readFile(marker(home), 'utf8').catch(() => ''));

  function mount({ desktop = false, home } = {}) {
    let handler;
    let proxyReady = false;
    let disposed = false;
    let cleanup;
    const ctx = {
      webServer: { port: 3080 },
      connection: { rpc: { handle: (_channel, fn) => { handler = fn; return () => {}; } } },
      get: (name) => desktop && name === 'desktopProfiles' ? {} : undefined,
      logger: () => ({
        info(message) { if (message.includes('proxy ready')) proxyReady = true; },
        warn() {}, error() {},
      }),
      effect: (callback) => { cleanup = callback(); },
    };
    // 公网访问只走自建中转：先写好中转地址与密钥，self 模式才起得来
    setRelayUrl('wss://relay.test/_relay/connect');
    setRelaySecret('relay-secret-' + 'x'.repeat(24));
    // Keep the real entry, service, RPC and filesystem. Only the network/process
    // boundaries are replaced; no service or persistence home is injected by default.
    apply(ctx, {}, {
      ...(home === undefined ? {} : { home }),
      createProxy: async () => ({ port: 3081, close: async () => {} }),
      startTunnel: async () => {
        starts += 1;
        return { url: 'https://example.trycloudflare.com', kill() {} };
      },
      // 公网只走自建中转：把出站长连接换成假的，测试不真的连服务器
      startRelayTunnel: async () => {
        starts += 1;
        return { url: 'https://device.relay.test', kill() {}, onExit() {} };
      },
      lanIPv4: () => '192.168.1.2',
      lanCandidates: async () => ['192.168.1.2'],
      encodeQr: async () => 'data:qr',
    });
    const dispose = async () => { if (!disposed) { disposed = true; await cleanup(); } };
    disposers.push(dispose);
    return {
      ready: () => waitFor(() => proxyReady, 'entry did not start its proxy'),
      call: (endpoint, payload = {}) => handler(endpoint, payload),
      dispose,
    };
  }
  function mountThrowing() {
    let handler;
    let proxyReady = false;
    let disposed = false;
    let cleanup;
    // cordis 形态：未 inject 的服务经 get 调用与属性访问两条路都抛 inject 错，
    // 不是返回 undefined。仅放行 apply 实际用到的宿主能力，其余名字一律抛。
    const base = {
      webServer: { port: 3080 },
      connection: { rpc: { handle: (_channel, fn) => { handler = fn; return () => {}; } } },
      get: (name) => { throw new Error(`cannot get property "${name}" without inject`); },
      logger: () => ({
        info(message) { if (message.includes('proxy ready')) proxyReady = true; },
        warn() {}, error() {},
      }),
      effect: (callback) => { cleanup = callback(); },
      on: undefined,
    };
    const ctx = new Proxy(base, {
      get(target, prop) {
        if (typeof prop === 'symbol') return undefined;
        if (prop in target) return target[prop];
        throw new Error(`cannot get property "${String(prop)}" without inject`);
      },
    });
    setRelayUrl('wss://relay.test/_relay/connect');
    setRelaySecret('relay-secret-' + 'x'.repeat(24));
    apply(ctx, {}, {
      createProxy: async () => ({ port: 3081, close: async () => {} }),
      startTunnel: async () => ({ url: 'https://example.trycloudflare.com', kill() {} }),
      startRelayTunnel: async () => ({ url: 'https://device.relay.test', kill() {}, onExit() {} }),
      lanIPv4: () => '192.168.1.2',
      lanCandidates: async () => ['192.168.1.2'],
      encodeQr: async () => 'data:qr',
    });
    const dispose = async () => { if (!disposed) { disposed = true; await cleanup(); } };
    disposers.push(dispose);
    return {
      ready: () => waitFor(() => proxyReady, 'entry did not start its proxy'),
      call: (endpoint, payload = {}) => handler(endpoint, payload),
      dispose,
    };
  }
  return { dir, mount, mountThrowing, hasMarker, starts: () => starts, restores: () => restores };
}

for (const desktop of [false, true]) {
  test(`plugin entry persists and restores tunnels using DSH_HOME (desktop=${desktop})`, async (t) => {
    const f = await fixture(t);
    const first = f.mount({ desktop });
    await first.ready();
    const started = await first.call(POCKET_ENDPOINTS.tunnelStart, { disclaimer: true });
    assert.equal(started.ok, true);
    assert.equal(f.starts(), 1);
    await waitFor(() => f.hasMarker(), 'production entry did not persist the tunnel marker in DSH_HOME');
    await first.dispose();
    assert.equal(await f.hasMarker(), true, 'unloading keeps the restoration marker');

    const restarted = f.mount({ desktop });
    await restarted.ready();
    await waitFor(() => f.restores() === 1, 'new entry did not finish restoring the previous tunnel');
    assert.equal(f.starts(), 2);
    const stopped = await restarted.call(POCKET_ENDPOINTS.tunnelStop);
    assert.equal(stopped.ok, true);
    await waitFor(async () => !await f.hasMarker(), 'manual stop did not clear the marker');
    await restarted.dispose();
  });
}

test('plugin entry preserves an explicit persistence home override', async (t) => {
  const f = await fixture(t);
  const override = join(f.dir, 'override');
  const entry = f.mount({ home: override });
  await entry.ready();
  assert.equal((await entry.call(POCKET_ENDPOINTS.tunnelStart, { disclaimer: true })).ok, true);
  await waitFor(() => f.hasMarker(override), 'explicit persistence home was not used');
  assert.equal(await f.hasMarker(), false, 'DSH_HOME must not replace an explicit home');
});

test('cordis Proxy 未 inject 桌面服务：apply 不抛异常且 status 标记非桌面', async (t) => {
  // 宿主进程带了 ELECTRON_RUN_AS_NODE=1，会把桌面短路条件提前成立；本用例要验的是服务解析
  const previousRunAsNode = process.env.ELECTRON_RUN_AS_NODE;
  delete process.env.ELECTRON_RUN_AS_NODE;
  t.after(() => {
    if (previousRunAsNode === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
    else process.env.ELECTRON_RUN_AS_NODE = previousRunAsNode;
  });
  const f = await fixture(t);
  const entry = f.mountThrowing();
  await entry.ready();
  const status = await entry.call(POCKET_ENDPOINTS.status, {});
  assert.equal(status.ok, true, '未 inject 服务抛 inject 错时 apply 必须正常完成');
  assert.equal(status.value.desktop, false, '没有 Electron 特征与桌面服务时必须按非桌面降级');
  await entry.dispose();
});
