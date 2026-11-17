// 自更新 profile 校验（安全修复）：profile 是 pocket.update 唯一外部输入，
// 必须限定字符集，防止注入到更新命令。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { installPocketRpc } from '../lib/web-rpc.js';
import { POCKET_ENDPOINTS } from '../client/api.js';

function fakeConn() {
  let handler = null;
  return {
    rpc: { handle: (_channel, fn) => { handler = fn; return () => {}; } },
    get handler() { return handler; },
  };
}

function makeRpc(perform) {
  const conn = fakeConn();
  installPocketRpc({ connection: conn }, {
    service: {},
    runUpdate: {
      perform,
      currentVersion: () => '1.0.0',
      loadedVersion: () => '1.0.0',
    },
    log: { error() {}, warn() {} },
  });
  return conn;
}

test('pocket.update：含 shell 元字符的 profile 被拒，perform 不被调用', async () => {
  const calls = [];
  const conn = makeRpc(async (p) => { calls.push(p); return { ok: true }; });
  const bad = [
    'web; rm -rf /',
    'web && calc',
    'web|whoami',
    '$(id)',
    '`id`',
    'web\nwhoami',
    '../../etc',
    'a b',
    '',
    'x'.repeat(65),
  ];
  for (const profile of bad) {
    const res = await conn.handler(POCKET_ENDPOINTS.update, { profile });
    assert.equal(res.ok, false, `非法 profile 必须被拒：${JSON.stringify(profile)}`);
  }
  assert.deepEqual(calls, [], '非法 profile 绝不能传给 perform');
});

test('pocket.update：合法 profile（字母数字下划线中划线）原样传给 perform', async () => {
  const calls = [];
  const conn = makeRpc(async (p) => { calls.push(p); return { ok: true }; });
  const res = await conn.handler(POCKET_ENDPOINTS.update, { profile: 'web_desktop-1' });
  assert.equal(res.ok, true);
  assert.deepEqual(calls, ['web_desktop-1']);
});

test('pocket.update：缺省 profile 回退为 web', async () => {
  const calls = [];
  const conn = makeRpc(async (p) => { calls.push(p); return { ok: true }; });
  const res = await conn.handler(POCKET_ENDPOINTS.update, {});
  assert.equal(res.ok, true);
  assert.deepEqual(calls, ['web']);
});
