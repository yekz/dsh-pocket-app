// 版本事实守卫：协议版本在契约，最低版本在各仓自己的清单。
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

import { PROTOCOL_VERSION } from '../../lib/relay-protocol.mjs';

const readText = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const readJson = (p) => JSON.parse(readText(p));

test('协议版本来自契约生成物', () => {
  const contract = readJson('contracts/domains/protocol.json');
  assert.equal(PROTOCOL_VERSION, contract.versions.protocol);
  assert.equal(Object.keys(contract.versions).length, 1, '共享契约只留协议版本');
});

test('最低版本由各仓清单自己声明', () => {
  assert.equal(readJson('package.json').dshPocket.minRelay, '0.1.0');
  assert.equal(readJson('package.json').dshPocket.minApp, '0.3.292');
  assert.equal(readJson('server/package.json').dshPocket.minPlugin, '2.12.11');
  assert.equal(readJson('app/package.json').dshPocket.minPlugin, '2.12.11');
});

test('握手双端都带版本字段，且服务端对旧客户端出声但不硬断', () => {
  const client = readText('lib/relay-client.mjs');
  const server = readText('server/relay.mjs');
  assert.match(client, /protocol: \{ v: PROTOCOL_VERSION, version: CLIENT_VERSION/, 'REGISTER 带插件版本');
  assert.match(server, /protocol: \{ v: PROTOCOL_VERSION, version: RELAY_VERSION/, 'REGISTERED 带 relay 版本');
  assert.match(server, /RELAY_FORCE_UPGRADE/, '硬断是显式开关，默认只警告');
  assert.match(server, /warning: compat\.warning/, '警告随回包下发');
  assert.match(client, /evaluateCompatibility\(msg\.protocol/, '插件侧也检查 relay 版本');
});
