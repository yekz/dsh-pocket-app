// 全自动 tailcat 首次 enroll 加固（红测试先行）。
//
// 根因：助手只在首帧拿白名单。enroll 以前只把 nodekey 写进磁盘，
// 正在运行的助手内存里还是旧名单，永远不产地址，enroll 白等 6 秒。
// 修法：写白名单后主动 host.setAllowed() 让助手带新名单重启节点。
//
// 这些用例注入假助手（options.host），不 spawn 真二进制。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createTailcatSession, TAILCAT_STATE_KEYS, ENROLL_TIMEOUT_MS } from '../lib/tailcat-session.mjs';
import { TUNNEL_PORT } from '../lib/tailcat-host.mjs';

const KEY = `nodekey:${'a'.repeat(64)}`;
const KEY2 = `nodekey:${'b'.repeat(64)}`;
const ADDR = 'tcAAAA';

/**
 * 假助手。只有收到 setAllowed 才产地址——精确复现「助手首帧拿了空白名单」的现场。
 */
function makeHost({ address = '' } = {}) {
  const commands = [];
  let addr = address;
  return {
    commands,
    setAddress(a) { addr = a; },
    status: () => ({ available: true, running: true, ready: true, address: addr, restarts: 0 }),
    start() {},
    pair(ttl) { commands.push({ command: 'pair', ttl }); },
    cancelPairing() { commands.push({ command: 'cancelPairing' }); },
    setAllowed(list) {
      commands.push({ command: 'setAllowed', allowedClients: [...list] });
      // 真助手收到 setAllowed 会带新名单重启节点，随后报 ready 带上地址。
      if (list.length) addr = ADDR;
    },
    ack() {},
    async close() {},
  };
}

function makeSession(host, { allowed = [], enrolled = false } = {}) {
  const written = [];
  const state = {
    [TAILCAT_STATE_KEYS.enabled]: true,
    [TAILCAT_STATE_KEYS.allowed]: allowed,
  };
  const session = createTailcatSession({
    host,
    readState: () => state,
    writeState: (patch) => {
      written.push(patch);
      Object.assign(state, patch);
    },
    enrollTimeoutMs: 300, // 红用例不等满 6 秒；生产仍用 ENROLL_TIMEOUT_MS。
    log: () => {},
  });
  return { session, written, state };
}

test('契约：默认报名预算仍是 6 秒，手机侧先超时', () => {
  assert.equal(ENROLL_TIMEOUT_MS, 6_000);
  assert.equal(TUNNEL_PORT, 48941);
});

test('首次 enroll：写白名单后推给助手，助手带新名单起节点后回 tc 地址', async () => {
  const host = makeHost(); // 起始无地址，名单内存为空
  const { session, written } = makeSession(host);

  const result = await session.enroll(KEY);

  assert.deepEqual(result, { address: ADDR, port: TUNNEL_PORT }, '加固后首次 enroll 应立即拿到地址');
  assert.ok(
    written.some((p) => Array.isArray(p[TAILCAT_STATE_KEYS.allowed]) && p[TAILCAT_STATE_KEYS.allowed].includes(KEY)),
    'nodekey 必须落盘',
  );
  const push = host.commands.find((c) => c.command === 'setAllowed');
  assert.ok(push, '必须主动通知运行中的助手重载白名单');
  assert.deepEqual(push.allowedClients, [KEY], '推给助手的名单必须包含新 key');
});

test('已落盘但助手无地址（真实卡死现场）：再推一次白名单让助手重新加载', async () => {
  // 现场：磁盘已有 key，助手是早先带空名单启动的，地址一直为空。
  const host = makeHost();
  const { session } = makeSession(host, { allowed: [KEY] });

  const result = await session.enroll(KEY);

  assert.deepEqual(result, { address: ADDR, port: TUNNEL_PORT }, '不能停在「key 已在名单」的快路径上空等');
  const push = host.commands.find((c) => c.command === 'setAllowed');
  assert.ok(push, '快路径无地址时也必须推白名单');
  assert.deepEqual(push.allowedClients, [KEY]);
});

test('地址已就绪且 key 已在名单：直接返回，不重启助手', async () => {
  const host = makeHost({ address: ADDR });
  const { session } = makeSession(host, { allowed: [KEY] });

  const result = await session.enroll(KEY);

  assert.deepEqual(result, { address: ADDR, port: TUNNEL_PORT });
  assert.equal(host.commands.filter((c) => c.command === 'setAllowed').length, 0, '地址已就绪不该反复重启助手');
});

test('第二个手机 enroll：白名单累积两人，推全量名单', async () => {
  const host = makeHost();
  const { session } = makeSession(host, { allowed: [KEY] });

  const result = await session.enroll(KEY2);

  assert.deepEqual(result, { address: ADDR, port: TUNNEL_PORT });
  const push = host.commands.find((c) => c.command === 'setAllowed');
  assert.deepEqual(push.allowedClients, [KEY, KEY2], '新 key 不能覆盖老 key');
});

test('非法 nodekey：拒绝，不写盘也不推助手', async () => {
  const host = makeHost();
  const { session, written } = makeSession(host);

  const result = await session.enroll('not-a-nodekey');

  assert.equal(result, null);
  assert.equal(written.length, 0);
  assert.equal(host.commands.length, 0);
});

test('助手没起来：如实失败，不写盘', async () => {
  const { session, written } = makeSession(null, {});
  // createTailcatSession 的 options.host=null 会走 ensureHost 找二进制；本机可能没有。
  // 用一个明确抛错的 resolveBinary 保证这条路径确定失败。
  const s = createTailcatSession({
    host: null,
    resolveBinary: () => null,
    readState: () => ({ [TAILCAT_STATE_KEYS.enabled]: true, [TAILCAT_STATE_KEYS.allowed]: [] }),
    writeState: () => {},
    log: () => {},
  });
  assert.equal(await s.enroll(KEY), null);
  assert.equal(written.length, 0);
  void session;
});
