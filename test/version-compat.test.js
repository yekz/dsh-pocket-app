import assert from 'node:assert/strict';
import test from 'node:test';

import { compareVersions, evaluateCompatibility, PROTOCOL_VERSION } from '../lib/relay-protocol.mjs';

test('协议版本来自契约生成物，不在协议模块写死', async () => {
  const generated = await import('../lib/generated/contracts.mjs');
  assert.equal(PROTOCOL_VERSION, generated.VERSIONS_PROTOCOL);
});

test('版本号比较：数字段、前导零、预发布', () => {
  assert.equal(compareVersions('2.12.11', '2.12.10'), 1);
  assert.equal(compareVersions('2.12.11', '2.13.0'), -1);
  assert.equal(compareVersions('0.1.0', '0.1.0'), 0);
  assert.equal(compareVersions('2.12.11', '2.12.11-beta.1'), 1);
});

test('缺少版本字段按未知处理，不阻断连接', () => {
  const r = evaluateCompatibility({}, 'plugin', '2.12.11');
  assert.equal(r.ok, true);
  assert.equal(r.unknown, true);
  assert.equal(r.warning, null);
});

test('对端版本低于最低要求时给出可读升级提示', () => {
  const r = evaluateCompatibility({ version: '2.11.0' }, 'plugin', '2.12.11');
  assert.equal(r.ok, false);
  assert.match(r.warning, /plugin/);
  assert.match(r.warning, /2\.12\.11/);
  assert.match(r.warning, /升级|upgrade/);
});

test('满足最低要求时通过', () => {
  const r = evaluateCompatibility({ version: '2.13.0' }, 'relay', '0.1.0');
  assert.equal(r.ok, true);
  assert.equal(r.warning, null);
});
