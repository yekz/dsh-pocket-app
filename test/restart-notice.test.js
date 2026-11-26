// H-12 回归：窄屏下 mobile-apply 的 status 探测不得吃掉一次性重启提示。
// 设置页依赖这枚标记显示「已重启」横幅并在 2 秒后自动刷新页面。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { installPocketRpc } from '../lib/web-rpc.js';
import { POCKET_ENDPOINTS, POCKET_RPC_CHANNEL } from '../client/api.js';

/** 最小 ctx.connection 桩：捕获 installPocketRpc 注册的 handler。 */
function fakeCtxConnection() {
  let handler = null;
  return {
    rpc: {
      handle(channel, fn, opts) {
        assert.equal(channel, POCKET_RPC_CHANNEL);
        assert.deepEqual(opts, { authority: 'loopback' });
        handler = fn;
        return () => { handler = null; };
      },
    },
    get handler() { return handler; },
  };
}

/** 最小 service 桩：status 只需返回可被 redactStatus 读取的空状态。 */
function fakeService() {
  return {
    status: async () => ({ proxyRunning: true }),
    dshPort: 3080,
    stopTunnel() {},
    startTunnel: async () => {},
  };
}

/**
 * restartNotice 模拟 lib/index.js 的 consumeRestartNotice：
 * 第一次读到 restarted.json 返回标记并删除文件，之后返回 null。
 */
function installWithOneShotNotice() {
  const notice = { at: Date.now(), pid: 4242 };
  let reads = 0;
  const conn = fakeCtxConnection();
  installPocketRpc({ connection: conn }, {
    service: fakeService(),
    restartNotice: async () => {
      reads += 1;
      return reads === 1 ? notice : null;
    },
    log: { error() {}, warn() {} },
  });
  return { conn, notice, reads: () => reads };
}

test('移动端 status 探测不消费重启提示，设置页仍收到横幅触发标记', async () => {
  const { conn, notice, reads } = installWithOneShotNotice();

  // 窄屏下 mobile-apply 先于设置页挂载发出 status 探测，只读 mobileRightbarEnabled。
  const probe = await conn.handler(POCKET_ENDPOINTS.status, { skipRestartNotice: true });
  assert.equal(probe.ok, true);
  assert.equal(reads(), 0, '探测不得调用一次性读取，否则 restarted.json 被删除');
  assert.equal(probe.value.restartNotice, null, '探测不携带重启提示');

  // 随后设置页的普通 status 调用应拿到同一枚标记。
  const settings = await conn.handler(POCKET_ENDPOINTS.status, {});
  assert.equal(settings.ok, true);
  assert.deepEqual(settings.value.restartNotice, notice, '设置页仍收到重启提示');
  assert.equal(reads(), 1, '只有设置页消费标记');
});

test('普通 status 仍是一次性消费：第二次调用返回 null', async () => {
  const { conn, notice, reads } = installWithOneShotNotice();

  const first = await conn.handler(POCKET_ENDPOINTS.status, {});
  assert.deepEqual(first.value.restartNotice, notice, '首次 status 返回标记');
  const second = await conn.handler(POCKET_ENDPOINTS.status, {});
  assert.equal(second.value.restartNotice, null, '一次性语义保持不变，横幅不会常驻');
  assert.equal(reads(), 2, '两次 status 各消费一次');
});

test('mobile-apply 的 status 探测显式标记 skipRestartNotice', async () => {
  const src = await readFile(new URL('../client/mobile/mobile-apply.tsx', import.meta.url), 'utf8');
  assert.match(
    src,
    /POCKET_ENDPOINTS\.status,\s*\{\s*skipRestartNotice:\s*true\s*\}/,
    '移动端探测必须显式跳过一次性提示消费',
  );
});
