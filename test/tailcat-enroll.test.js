// 全自动 tailcat：手机连上内网/公网后，经已认证 RPC 报 nodekey，电脑端加白名单并回 tc 地址。
// 红测试先行：这些断言在当前代码上必须失败，实现后再转绿。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { installPocketRpc, buildAddPayload } from '../lib/web-rpc.js';
import { POCKET_ENDPOINTS } from '../client/api.js';

const NODEKEY = 'nodekey:' + 'a'.repeat(64);
const ADDR = 'tc' + 'x'.repeat(40);

function makeConn(overrides = {}) {
  let handler = null;
  const injected = {
    service: { status: async () => ({ dshPort: 3080 }) },
    tailcatEnroll: async () => ({ address: ADDR, port: 48941 }),
    log: { error() {}, warn() {} },
    ...overrides,
  };
  installPocketRpc({ connection: { rpc: { handle: (_c, fn) => { handler = fn; return () => {}; } } } }, injected);
  return { handler: (ep, payload) => handler(ep, payload), injected };
}

test('契约：client 暴露 tailcat.enroll 端点', () => {
  assert.equal(POCKET_ENDPOINTS.tailcatEnroll, 'tailcat.enroll');
});

test('RPC tailcat.enroll：转发 nodekey 到 enroll，响应带回 tc 地址', async () => {
  let seen = null;
  const { handler } = makeConn({
    tailcatEnroll: async (key) => { seen = key; return { address: ADDR, port: 48941 }; },
  });
  const res = await handler(POCKET_ENDPOINTS.tailcatEnroll, { nodekey: NODEKEY });
  assert.equal(res.ok, true, '合法 nodekey 应注册成功');
  assert.equal(seen, NODEKEY, 'nodekey 必须原样转发给会话层');
  assert.equal(res.value.address, ADDR, '响应必须带回 tc 地址，手机据此直接连');
  assert.equal(res.value.port, 48941);
});

test('RPC tailcat.enroll：拒绝非法 nodekey，不碰会话层', async () => {
  let called = false;
  const { handler } = makeConn({
    tailcatEnroll: async () => { called = true; return { address: ADDR, port: 48941 }; },
  });
  for (const bad of ['not-a-key', 'privkey:' + 'a'.repeat(64), 'nodekey:short', '', undefined]) {
    const res = await handler(POCKET_ENDPOINTS.tailcatEnroll, { nodekey: bad });
    assert.equal(res.ok, false, `非法 nodekey 必须拒绝：${bad}`);
  }
  assert.equal(called, false, '非法 nodekey 绝不能转发到会话层');
});

test('RPC tailcat.enroll：助手没就绪时如实失败', async () => {
  const { handler } = makeConn({ tailcatEnroll: async () => null });
  const res = await handler(POCKET_ENDPOINTS.tailcatEnroll, { nodekey: NODEKEY });
  assert.equal(res.ok, false, 'enroll 返回 null 时注册失败');
});

test('buildAddPayload：tc 地址并入「添加这台电脑」载荷', () => {
  const payload = buildAddPayload({
    name: 'PC', lanUrl: 'http://10.0.0.2:3081', lanPin: 'lan12345',
    wanUrl: 'https://x.trycloudflare.com', wanPin: 'wan12345', tc: 'tcABC123',
  });
  const q = new URL(payload).searchParams;
  assert.equal(q.get('tc'), 'tcABC123', '载荷要带 tc 地址，手机扫码后可直接用');
  assert.equal(q.get('lan'), 'http://10.0.0.2:3081', '原有 lan 不受影响');
  assert.equal(q.get('wan'), 'https://x.trycloudflare.com', '原有 wan 不受影响');
});

test('设置页：Tailcat 只留开关，不再有配对码/倒计时/白名单 UI', () => {
  const src = readFileSync(new URL('../client/index.jsx', import.meta.url), 'utf8');
  assert.match(src, /tailcatSetEnabled/, '必须保留 Tailcat 开关');
  assert.match(src, /setTailcat\(/, '开关必须接到 setTailcat 处理函数');
  // 去掉注释行后检查渲染代码：不得再调用配对窗口/吊销这两个端点。
  const code = src.split('\n').filter((line) => !line.trimStart().startsWith('//')).join('\n');
  assert.doesNotMatch(code, /POCKET_ENDPOINTS\.tailcatPair\b/, '配对码入口不能出现在渲染代码里');
  assert.doesNotMatch(code, /POCKET_ENDPOINTS\.tailcatRevoke\b/, '白名单吊销 UI 不能出现在渲染代码里');
});

test('设计稿：Tailcat 区块改为全自动描述，删掉配对码/白名单', () => {
  const src = readFileSync(new URL('../.huashu-design/pocket-settings-v2.html', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /生成配对码/, '设计稿不能再有配对码按钮');
  assert.doesNotMatch(src, /白名单/, '设计稿不能再有白名单区块');
  assert.match(src, /全自动/, '设计稿应写明全自动');
});
