// H-10 / H-11：会话层每次拉助手都现读磁盘；写盘失败要如实回报。
//
// H-11 用 writeState: () => null 精确复现 settings.writeTailcatState 的失败返回：
// 现有实现只看「有没有抛异常」，null 被当成成功，于是 ack ok=true。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTailcatSession, TAILCAT_STATE_KEYS } from '../lib/tailcat-session.mjs';

const PRIV = `privkey:${'a'.repeat(64)}`;
const KEY = `nodekey:${'a'.repeat(64)}`;
const ADDR = 'tcAAAA';

function commandHost({ address = '' } = {}) {
  const commands = [];
  let addr = address;
  return {
    commands,
    start() {},
    status: () => ({ available: true, running: true, ready: true, address: addr, restarts: 0 }),
    pair(ttl) { commands.push({ command: 'pair', ttl }); },
    setAllowed(list) {
      commands.push({ command: 'setAllowed', allowedClients: [...list] });
      if (list.length) addr = ADDR;
    },
    ack(id, ok) { commands.push({ command: 'ack', id, ok }); },
    async close() {},
  };
}

test('H-10：会话交给助手的是现读回调，回调每次都从磁盘取值', () => {
  const store = {
    [TAILCAT_STATE_KEYS.enabled]: true,
    [TAILCAT_STATE_KEYS.identity]: 'saved-A',
    [TAILCAT_STATE_KEYS.allowed]: [KEY],
  };
  let opts = null;
  const session = createTailcatSession({
    createHost: (given) => {
      opts = given;
      return commandHost();
    },
    resolveBinary: () => '/fake/helper',
    readState: () => store,
    writeState: () => ({}),
    log: () => {},
  });

  session.start();

  assert.ok(opts, '会话应创建助手');
  assert.equal(typeof opts.readLaunchState, 'function', '必须给助手一个现读回调，崩溃重启才不会用旧身份');
  assert.deepEqual(opts.readLaunchState(), { state: 'saved-A', allowedClients: [KEY] });
  store[TAILCAT_STATE_KEYS.identity] = 'saved-B';
  store[TAILCAT_STATE_KEYS.allowed] = [];
  assert.deepEqual(opts.readLaunchState(), { state: 'saved-B', allowedClients: [] }, '回调不能缓存首帧的值');
});

test('H-11：persist 写盘返回 null（未落盘）时回执 ok=false', () => {
  const host = commandHost();
  const session = createTailcatSession({
    host,
    readState: () => ({}),
    writeState: () => null,
    log: () => {},
  });
  session.start();

  session._event({ event: 'persist', id: 'k1', state: PRIV, allowedClients: [] });

  assert.deepEqual(host.commands.at(-1), { command: 'ack', id: 'k1', ok: false }, '不能让助手以为身份存住了');
});

test('H-11：enroll 写白名单返回 null 时返回失败，不谎报报名成功', async () => {
  const host = commandHost();
  const session = createTailcatSession({
    host,
    readState: () => ({ [TAILCAT_STATE_KEYS.enabled]: true, [TAILCAT_STATE_KEYS.allowed]: [] }),
    writeState: () => null,
    log: () => {},
  });
  session.start();

  const result = await session.enroll(KEY);

  assert.equal(result, null, '没落盘就不该给手机可用地址');
});

test('H-11：setAllowed 写白名单返回 null 时返回失败信号', () => {
  const host = commandHost();
  const session = createTailcatSession({
    host,
    readState: () => ({
      [TAILCAT_STATE_KEYS.enabled]: true,
      [TAILCAT_STATE_KEYS.identity]: 'saved',
      [TAILCAT_STATE_KEYS.allowed]: [KEY],
    }),
    writeState: () => null,
    log: () => {},
  });
  session.start();

  assert.equal(session.setAllowed([]), null, '吊销没落盘必须如实报失败');
});
