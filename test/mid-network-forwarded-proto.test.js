// M-1 回归：X-Forwarded-Proto 不得成为客户端自带的公网入口信号。
// 与 cf-* 同类：局域网客户端伪造该头曾可绕过「局域网访问已关闭」的 403 门。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isPublicRequest, policyHost } from '../lib/proxy.mjs';

const req = (headers, addr) => ({ socket: { remoteAddress: addr }, headers });

test('M-1：局域网来源自带 X-Forwarded-Proto: https 不算公网信号', () => {
  const r = req({ host: '127.0.0.1:3081', 'x-forwarded-proto': 'https' }, '192.168.1.50');
  assert.equal(
    isPublicRequest(r, policyHost(r, '127.0.0.1:3081')),
    false,
    'LAN 客户端不能靠自带 XFP 把 localhost 声明抬成公网入口',
  );
  const r2 = req({ host: 'router.local:3081', 'x-forwarded-proto': 'https' }, '10.0.0.8');
  assert.equal(isPublicRequest(r2, policyHost(r2, 'router.local:3081')), false, 'LAN 主机名同样不受 XFP 影响');
});

test('M-1：回环来源只有 XFP、没有权威隧道标记时仍不算公网信号', () => {
  const r = req({ host: '127.0.0.1:3081', 'x-forwarded-proto': 'https' }, '127.0.0.1');
  assert.equal(isPublicRequest(r, '127.0.0.1:3081'), false, 'XFP 单独出现不足以证明公网入口');
});

test('M-1：公网 TCP 源地址 + XFP 仍是公网信号（保留已测行为）', () => {
  const r = req({ host: '127.0.0.1:3081', 'x-forwarded-proto': 'https' }, '203.0.113.9');
  assert.equal(isPublicRequest(r, '127.0.0.1:3081'), true, '不可伪造的公网源地址照旧判公网');
});

test('M-1：回环来源的 cf 头 + XFP 仍是公网信号（relay 权威注入路径）', () => {
  const r = req({ host: '127.0.0.1:3081', 'x-forwarded-proto': 'https', 'cf-connecting-ip': '1.2.3.4' }, '127.0.0.1');
  assert.equal(isPublicRequest(r, '127.0.0.1:3081'), true, '权威标记在场时隧道请求不被降级');
});
