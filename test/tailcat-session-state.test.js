// tailcat 助手身份契约（红测试先行）。
//
// 根因：未配对时 tailcatState() 返回空字符串 ''，会话层用 `?? null` 传首帧。
// 空字符串不会被 ?? 换成 null，助手收到 state:"" 直接报 invalid-state，
// 永不生成身份、永不产隧道地址——现场 enroll 12 秒超时的真正原因。
// 修法：首帧身份用 `|| null`，空串按「没有身份」处理（助手会生成新身份并回 persist）。
//
// 这些用例注入 createHost，捕获传给助手的首帧配置，不 spawn 真二进制。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createTailcatSession, TAILCAT_STATE_KEYS } from '../lib/tailcat-session.mjs';

const KEY = `nodekey:${'a'.repeat(64)}`;
const IDENTITY = '{"version":1,"privateKey":"privkey:abc"}';

/** 捕获首帧配置的假助手。 */
function makeCaptureHost() {
  return {
    configs: [],
    status: () => ({ available: true, running: true, ready: true, address: '', restarts: 0 }),
    start() {},
    setAllowed() {},
    pair() {},
    cancelPairing() {},
    ack() {},
    async close() {},
  };
}

function makeSession({ identity, allowed = [] }) {
  const host = makeCaptureHost();
  const state = {
    [TAILCAT_STATE_KEYS.enabled]: true,
    [TAILCAT_STATE_KEYS.allowed]: allowed,
  };
  if (identity !== undefined) state[TAILCAT_STATE_KEYS.identity] = identity;
  const session = createTailcatSession({
    createHost: (config) => {
      host.configs.push(config);
      return host;
    },
    resolveBinary: () => '/fake/dsh-tailcat-host',
    readState: () => state,
    writeState: (patch) => Object.assign(state, patch),
    localPort: 48941,
    log: () => {},
  });
  return { session, host };
}

test('空字符串身份必须转成 null 传给助手（否则助手报 invalid-state）', () => {
  const { session, host } = makeSession({ identity: '', allowed: [KEY] });

  session.start();

  assert.equal(host.configs.length, 1, 'start 应创建一个助手');
  assert.equal(
    host.configs[0].state,
    null,
    '空字符串身份必须归一成 null；助手收到 state:"" 会报 invalid-state 拒绝启动',
  );
});

test('缺失身份字段也传 null（首次启动，无 tailcatState 键）', () => {
  const { session, host } = makeSession({ allowed: [KEY] });

  session.start();

  assert.equal(host.configs.length, 1);
  assert.equal(host.configs[0].state, null, '没有身份键时必须传 null');
});

test('合法身份串原样传给助手（不能过度归一，否则丢已配对身份）', () => {
  const { session, host } = makeSession({ identity: IDENTITY, allowed: [KEY] });

  session.start();

  assert.equal(host.configs.length, 1);
  assert.equal(host.configs[0].state, IDENTITY, '已有身份必须原样透传，绝不能清掉');
});
