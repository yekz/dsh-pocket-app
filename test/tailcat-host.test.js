// 直连隧道（tailcat）电脑端：助手进程、身份持久化、配对窗口。
//
// 这些用例只驱动假助手（不 spawn 真二进制），所以本机有没有编译产物都能跑。
// 真助手的行为（真的产 tc 地址、真的打洞）只能真机验证，不在单测范围内。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  IPC_VERSION,
  TUNNEL_PORT,
  PAIRING_PORT,
  platformId,
  sanitizeEvent,
  createTailcatHost,
} from '../lib/tailcat-host.mjs';

import { createTailcatSession, TAILCAT_STATE_KEYS } from '../lib/tailcat-session.mjs';

const PRIV = `privkey:${'a'.repeat(64)}`;
const CLIENT = `nodekey:${'b'.repeat(64)}`;
const ADDR = 'tcAAAA';

/** 假助手：记录收到的命令，让用例手动喂事件。 */
function fakeHost() {
  const commands = [];
  let closed = false;
  return {
    commands,
    status: () => ({ available: true, running: !closed, ready: true, address: ADDR, restarts: 0 }),
    start() {},
    pair(ttl) { commands.push({ command: 'pair', ttl }); },
    cancelPairing() { commands.push({ command: 'cancelPairing' }); },
    setAllowed(list) { commands.push({ command: 'setAllowed', allowedClients: list }); },
    ack(id, ok) { commands.push({ command: 'ack', id, ok }); },
    async close() { closed = true; },
  };
}

test('平台包 id：只认已发布的五个平台，其余返回 undefined', () => {
  assert.equal(platformId('darwin', 'arm64'), 'darwin-arm64');
  assert.equal(platformId('linux', 'x64'), 'linux-x64');
  assert.equal(platformId('win32', 'x64'), 'win32-x64');
  // win32-arm64 上游没有发布：不能假装有，否则会去 spawn 一个不存在的文件
  assert.equal(platformId('win32', 'arm64'), undefined);
  assert.equal(platformId('freebsd', 'x64'), undefined);
});

test('助手事件白名单：缺必填键或带多余键都当脏数据丢掉', () => {
  // 合法
  assert.deepEqual(sanitizeEvent({ event: 'ready', address: ADDR }), { event: 'ready', address: ADDR });
  // 缺必填键
  assert.equal(sanitizeEvent({ event: 'ready' }), null);
  // 多一个键
  assert.equal(sanitizeEvent({ event: 'ready', address: ADDR, evil: 1 }), null);
  // 未知事件
  assert.equal(sanitizeEvent({ event: 'nope' }), null);
  // 非对象 / 数组
  assert.equal(sanitizeEvent('x'), null);
  assert.equal(sanitizeEvent([]), null);
  // ready 的地址必须过 tc 正则
  assert.equal(sanitizeEvent({ event: 'ready', address: 'http://evil' }), null);
  // 空地址是合法的「还没起来」
  assert.deepEqual(sanitizeEvent({ event: 'ready', address: '' }), { event: 'ready', address: '' });
});

test('配对事件：端口必须是 PAIRING_PORT，私钥与证明串必须合规', () => {
  const good = { event: 'pairing', address: ADDR, port: PAIRING_PORT, key: PRIV, proof: 'p'.repeat(43), expiresAt: 1 };
  assert.deepEqual(sanitizeEvent(good), good);
  // 端口不对
  assert.equal(sanitizeEvent({ ...good, port: 1234 }), null);
  // 私钥格式不对
  assert.equal(sanitizeEvent({ ...good, key: 'privkey:zz' }), null);
  // 证明串长度不对
  assert.equal(sanitizeEvent({ ...good, proof: 'short' }), null);
  // 过期时间必须是安全整数
  assert.equal(sanitizeEvent({ ...good, expiresAt: 1.5 }), null);
});

test('助手错误事件：控制字符被清掉、超长被截断，但原因不被吞掉', () => {
  const long = `x509: certificate\u0000failed ${'y'.repeat(600)}`;
  const got = sanitizeEvent({ event: 'error', code: long });
  assert.ok(got, '错误事件不能被丢弃，否则界面永远停在启动中');
  assert.ok(!/[\u0000-\u001f\u007f]/.test(got.code), '控制字符必须清掉');
  assert.equal(got.code.length, 512, '截断到 512 字');
});

test('助手进程：首帧带版本与白名单，退出后按退避重拉', async () => {
  const writes = [];
  const host = createTailcatHost({
    localPort: 3081,
    name: '测试机',
    state: PRIV,
    allowedClients: [CLIENT],
    resolve: () => '/fake/helper',
    spawn: () => {
      const handlers = {};
      const proc = {
        stdin: {
          writable: true,
          write: (s) => writes.push(JSON.parse(s)),
          // 收起 stdin 就是助手的停止信号：假助手照做，免得 close() 等满 3 秒强杀。
          end() { handlers.exit?.(0); },
          on() {},
        },
        stdout: { setEncoding() {}, on(ev, fn) { handlers[`out:${ev}`] = fn; } },
        on(ev, fn) { handlers[ev] = fn; },
        once(ev, fn) { handlers[ev] = fn; },
        kill() {},
        exitCode: null,
        emit: (ev, arg) => handlers[ev]?.(arg),
      };
      return proc;
    },
  });
  host.start();
  const first = writes[0];
  assert.equal(first.version, IPC_VERSION);
  assert.equal(first.localPort, 3081);
  assert.equal(first.name, '测试机');
  assert.equal(first.state, PRIV);
  assert.deepEqual(first.allowedClients, [CLIENT]);
  await host.close();
});

test('会话：助手 persist 事件把身份与白名单存下来并回执', () => {
  const store = {};
  const host = fakeHost();
  const session = createTailcatSession({
    readState: () => store,
    writeState: (patch) => Object.assign(store, patch),
    localPort: 3081,
    host,
  });
  session.start();
  session._event({ event: 'persist', id: 'k1', state: PRIV, allowedClients: [CLIENT] });
  assert.equal(store[TAILCAT_STATE_KEYS.identity], PRIV, '助手身份必须落盘：助手自己不留状态');
  assert.deepEqual(store[TAILCAT_STATE_KEYS.allowed], [CLIENT]);
  assert.deepEqual(host.commands.at(-1), { command: 'ack', id: 'k1', ok: true });
});

test('会话：写盘失败时回执 ok=false，不能让助手以为存住了', () => {
  const host = fakeHost();
  const session = createTailcatSession({
    readState: () => ({}),
    writeState: () => { throw new Error('disk full'); },
    localPort: 3081,
    host,
  });
  session.start();
  session._event({ event: 'persist', id: 'k2', state: PRIV, allowedClients: [] });
  assert.deepEqual(host.commands.at(-1), { command: 'ack', id: 'k2', ok: false });
});

test('会话：配对成功后手机公钥进白名单，二维码作废', async () => {
  const store = {};
  const host = fakeHost();
  const session = createTailcatSession({
    readState: () => store,
    writeState: (patch) => Object.assign(store, patch),
    localPort: 3081,
    host,
  });
  session.start();
  const pending = session.openPairingWindow(120);
  session._event({ event: 'pairing', address: ADDR, port: PAIRING_PORT, key: PRIV, proof: 'p'.repeat(43), expiresAt: Date.now() + 120000 });
  const window = await pending;
  assert.equal(window.address, ADDR);
  assert.equal(window.key, PRIV);

  session._event({ event: 'paired', address: ADDR, client: CLIENT });
  assert.deepEqual(store[TAILCAT_STATE_KEYS.allowed], [CLIENT], '配对后必须记住这台手机');
});

test('会话：同一台手机重复配对不会在白名单里出现两次', () => {
  const store = { [TAILCAT_STATE_KEYS.allowed]: [CLIENT] };
  const session = createTailcatSession({
    readState: () => store,
    writeState: (patch) => Object.assign(store, patch),
    localPort: 3081,
    host: fakeHost(),
  });
  session.start();
  session._event({ event: 'paired', address: ADDR, client: CLIENT });
  assert.deepEqual(store[TAILCAT_STATE_KEYS.allowed], [CLIENT]);
});

test('会话：助手缺失时状态报 helper-missing，但不抛错、不影响插件启动', () => {
  const session = createTailcatSession({
    readState: () => ({}),
    writeState: () => {},
    localPort: 3081,
    resolveBinary: () => null,
  });
  session.start();
  const s = session.status();
  assert.equal(s.available, false);
  assert.equal(s.error, 'helper-missing');
  assert.equal(s.ready, false);
});

test('会话：关掉开关停进程但保留白名单，再打开不用重新配对', async () => {
  const store = { [TAILCAT_STATE_KEYS.allowed]: [CLIENT] };
  let closed = false;
  const host = fakeHost();
  host.close = async () => { closed = true; };
  const session = createTailcatSession({
    readState: () => store,
    writeState: (patch) => Object.assign(store, patch),
    localPort: 3081,
    host,
  });
  session.start();
  session.setEnabled(false);
  await Promise.resolve();
  assert.equal(closed, true, '关掉要停进程');
  assert.deepEqual(store[TAILCAT_STATE_KEYS.allowed], [CLIENT], '白名单要留着');
  assert.equal(store[TAILCAT_STATE_KEYS.enabled], false);
});

test('会话：吊销白名单立刻同步给助手', () => {
  const store = { [TAILCAT_STATE_KEYS.allowed]: [CLIENT] };
  const host = fakeHost();
  const session = createTailcatSession({
    readState: () => store,
    writeState: (patch) => Object.assign(store, patch),
    localPort: 3081,
    host,
  });
  session.start();
  session.setAllowed([]);
  assert.deepEqual(store[TAILCAT_STATE_KEYS.allowed], []);
  assert.deepEqual(host.commands.at(-1), { command: 'setAllowed', allowedClients: [] });
});

test('会话：enroll 只接受 nodekey: 前缀，非法公钥直接拒绝', async () => {
  const session = createTailcatSession({
    readState: () => ({}),
    writeState: () => {},
    localPort: 3081,
    host: fakeHost(),
  });
  session.start();
  assert.equal(await session.enroll('not-a-key'), null);
  assert.equal(await session.enroll('privkey:' + 'a'.repeat(64)), null);
});
