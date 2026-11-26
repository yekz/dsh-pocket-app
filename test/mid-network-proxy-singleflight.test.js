// M-40 回归：并发 startProxy() 必须复用同一次在途启动，不能绑定两次。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createPocketService } from '../lib/service.mjs';

const stubInternals = (createProxy) => ({
  createProxy,
  lanIPv4: () => '192.168.1.50',
  lanCandidates: async () => ['192.168.1.50'],
});

test('M-40：并发 startProxy 只调用一次 createProxy，都拿到同一实例', async () => {
  let calls = 0;
  const instance = { port: 4081, close: async () => {} };
  const service = createPocketService({
    dshPort: 3080,
    internals: stubInternals(async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 30)); // 放大竞态窗口
      return instance;
    }),
  });
  try {
    const results = await Promise.all([service.startProxy(), service.startProxy(), service.startProxy()]);
    assert.equal(calls, 1, '并发调用必须复用在途 promise，不能重复绑定');
    for (const got of results) assert.equal(got, instance);
    assert.equal(await service.startProxy(), instance, '启动完成后继续复用已有实例');
    assert.equal(calls, 1);
  } finally {
    await service.dispose();
  }
});

test('M-40：启动失败后再次 startProxy 可以重试', async () => {
  let calls = 0;
  const instance = { port: 4082, close: async () => {} };
  const service = createPocketService({
    dshPort: 3080,
    internals: stubInternals(async () => {
      calls += 1;
      if (calls === 1) throw new Error('boom');
      return instance;
    }),
  });
  try {
    await assert.rejects(() => service.startProxy(), /boom/);
    assert.equal(await service.startProxy(), instance, '失败后必须清掉在途 promise，允许重试');
    assert.equal(calls, 2);
  } finally {
    await service.dispose();
  }
});
