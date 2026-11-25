// 认证可信注入头回归测试：cf-* 只在权威注入路径上算公网信号。
// 局域网客户端自带的 cf-* 头不得把请求抬成公网入口，进而绕过 lanEnabled=false 的门禁。
// relay 从回环注入 cf-connecting-ip，tailcat 有自己的标记头，两条合法路径行为不变。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isPublicRequest, policyHost, TAILCAT_VIA_HEADER, VIA_TAILCAT } from '../lib/proxy.mjs';

const LAN_ADDR = '192.168.1.7';
const LOOPBACK_HOST = '127.0.0.1:3081';

const requestFrom = (headers, remoteAddress) => ({ headers, socket: { remoteAddress } });

test('isPublicRequest：局域网来源自带 cf-ipcountry 不算公网信号', () => {
  const req = requestFrom({ host: LOOPBACK_HOST, 'cf-ipcountry': 'CN' }, LAN_ADDR);
  assert.equal(isPublicRequest(req, LOOPBACK_HOST), false, '局域网伪造的 cf-ipcountry 不得抬成公网');
});

test('isPublicRequest：局域网来源自带 cf-connecting-ip 不算公网信号', () => {
  const req = requestFrom({ host: LOOPBACK_HOST, 'cf-connecting-ip': '1.2.3.4' }, LAN_ADDR);
  assert.equal(isPublicRequest(req, LOOPBACK_HOST), false, '局域网伪造的 cf-connecting-ip 不得抬成公网');
});

test('isPublicRequest：局域网来源自带 cf-ray 不算公网信号', () => {
  const req = requestFrom({ host: LOOPBACK_HOST, 'cf-ray': 'abc' }, LAN_ADDR);
  assert.equal(isPublicRequest(req, LOOPBACK_HOST), false, '局域网伪造的 cf-ray 不得抬成公网');
});

test('policyHost：局域网来源的 cf 头不得按公网收紧 Host', () => {
  const req = requestFrom({ host: LOOPBACK_HOST, 'cf-ipcountry': 'CN' }, LAN_ADDR);
  assert.notEqual(policyHost(req, LOOPBACK_HOST), 'dsh-pocket.public.invalid', '策略 Host 不应变成公网隧道 Host');
});

test('isPublicRequest：回环来源的 cf 头仍是公网信号（relay 注入路径）', () => {
  const req = requestFrom({ host: LOOPBACK_HOST, 'cf-connecting-ip': '1.2.3.4' }, '127.0.0.1');
  assert.equal(isPublicRequest(req, LOOPBACK_HOST), true, 'relay 经回环注入的 cf-connecting-ip 照旧判公网');
});

test('isPublicRequest：tailcat 标记头仍是公网信号', () => {
  const req = requestFrom({ host: LOOPBACK_HOST, [TAILCAT_VIA_HEADER]: VIA_TAILCAT }, '127.0.0.1');
  assert.equal(isPublicRequest(req, LOOPBACK_HOST), true, '落脚代理写入的标记头照旧判公网');
});
