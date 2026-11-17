// tailcat 启动自愈（红测试先行）。
//
// 现场僵尸状态：白名单有 key，但身份（tailcatState）从没落盘。
// 这是升级前「助手带空白名单启动、从没走完 persist」留下的坏状态。
// 这种助手内存名单为空、永远产不出隧道地址，enroll 只会白等 6 秒。
//
// 自愈判据：开启 + 白名单非空 + 身份缺失 + 助手无地址。
// 自愈动作：setEnabled(false→true) 销毁旧助手，用磁盘白名单全新启动，
//          让它重走 persist→ack→ready 产出地址。
//
// 触发点两个：start()（全新启动）与 enroll()（升级热加载现场，start 不会重跑）。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createTailcatSession, TAILCAT_STATE_KEYS } from '../lib/tailcat-session.mjs';
import { TUNNEL_PORT } from '../lib/tailcat-host.mjs';

const KEY = `nodekey:${'a'.repeat(64)}`;
const ADDR = 'tcHEALED';

/** 假助手。带白名单启动的才产地址——精确区分僵尸助手与重建后的新助手。 */
function makeHost({ address = '', stubborn = false } = {}) {
  const commands = [];
  let addr = address;
  return {
    commands,
    closed: false,
    setAddress(a) { addr = a; },
    status: () => ({ available: true, running: true, ready: true, address: addr, restarts: 0 }),
    start() {},
    pair(ttl) { commands.push({ command: 'pair', ttl }); },
    setAllowed(list) {
      commands.push({ command: 'setAllowed', allowedClients: [...list] });
      // stubborn = 僵尸助手：内部状态坏了，推白名单也不产地址（现场真实表现）。
      if (list.length && !stubborn) addr = ADDR;
    },
    ack() {},
    async close() { this.closed = true; },
  };
}

/** 假助手工厂：新助手按首帧白名单决定有没有地址。 */
function makeFactory() {
  const created = [];
  const factory = (opts) => {
    const initialAllowed = [...(opts.allowedClients || [])];
    const h = makeHost({ address: initialAllowed.length ? ADDR : '' });
    h.initialAllowed = initialAllowed;
    created.push(h);
    return h;
  };
  factory.created = created;
  return factory;
}

function makeSession({ host, factory, state }) {
  const written = [];
  const session = createTailcatSession({
    host,
    createHost: factory,
    resolveBinary: () => '/fake/tailcat-host',
    readState: () => state,
    writeState: (patch) => { written.push(patch); Object.assign(state, patch); },
    enrollTimeoutMs: 300,
    log: () => {},
  });
  return { session, written, state };
}

function zombieState() {
  return {
    [TAILCAT_STATE_KEYS.enabled]: true,
    [TAILCAT_STATE_KEYS.allowed]: [KEY],
    // 故意不写 identity —— 现场僵尸状态的核心信号
  };
}

test('契约：重建助手的隧道端口不变', () => {
  assert.equal(TUNNEL_PORT, 48941);
});

test('僵尸状态在 start() 自愈：关掉旧助手，带磁盘白名单重建', () => {
  const oldHost = makeHost({ address: '' });
  const factory = makeFactory();
  const { session } = makeSession({ host: oldHost, factory, state: zombieState() });

  session.start();

  assert.equal(oldHost.closed, true, '旧僵尸助手应被关闭');
  assert.equal(factory.created.length, 1, '应全新启动一个助手');
  assert.deepEqual(factory.created[0].initialAllowed, [KEY], '新助手首帧应带磁盘白名单');
});

test('僵尸状态在 enroll() 自愈：setAllowed 无效也能靠重建救回（升级现场）', async () => {
  // stubborn = 老助手内部状态坏了，推白名单也不产地址——现场 enroll 白等 6 秒的表现。
  const oldHost = makeHost({ address: '', stubborn: true });
  const factory = makeFactory();
  const { session } = makeSession({ host: oldHost, factory, state: zombieState() });

  const result = await session.enroll(KEY);

  assert.deepEqual(result, { address: ADDR, port: TUNNEL_PORT }, '自愈重建后 enroll 应立即拿到地址');
  assert.equal(oldHost.closed, true, '旧僵尸助手应被关闭');
  assert.equal(factory.created.length, 1, '应全新启动一个助手');
});

test('正常状态（身份已落盘）：start() 不误触发重建', () => {
  const host = makeHost({ address: ADDR });
  const factory = makeFactory();
  const state = zombieState();
  state[TAILCAT_STATE_KEYS.identity] = 'saved-state-json';
  const { session } = makeSession({ host, factory, state });

  session.start();

  assert.equal(factory.created.length, 0, '身份已落盘说明助手正常，不该重建');
  assert.equal(host.closed, false);
});

test('白名单为空（首次启动）：不触发自愈', () => {
  const host = makeHost({ address: '' });
  const factory = makeFactory();
  const state = {
    [TAILCAT_STATE_KEYS.enabled]: true,
    [TAILCAT_STATE_KEYS.allowed]: [],
  };
  const { session } = makeSession({ host, factory, state });

  session.start();

  assert.equal(factory.created.length, 0, '还没配对过，不需要重建');
});

test('开关关闭：不触发自愈', () => {
  const host = makeHost({ address: '' });
  const factory = makeFactory();
  const state = zombieState();
  state[TAILCAT_STATE_KEYS.enabled] = false;
  const { session } = makeSession({ host, factory, state });

  session.start();

  assert.equal(factory.created.length, 0, '开关关闭时不该动助手');
});
