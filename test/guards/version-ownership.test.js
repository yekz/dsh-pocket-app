// 版本归属守卫：每个仓管自己的版本与对端最低要求，共享契约只留线协议版本。
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (p) => JSON.parse(readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8'));
const readText = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('插件仓声明自己版本与对端最低要求', () => {
  const pkg = read('package.json');
  assert.ok(pkg.version, '插件有自己的版本号');
  assert.ok(pkg.dshPocket?.minRelay, '插件声明 relay 最低版本');
  assert.ok(pkg.dshPocket?.minApp, '插件声明 App 最低版本');
});

test('relay 仓声明自己版本与插件最低要求', () => {
  const pkg = read('server/package.json');
  assert.ok(pkg.version, 'relay 有自己的版本号');
  assert.ok(pkg.dshPocket?.minPlugin, 'relay 声明插件最低版本');
});

test('App 仓声明自己版本与插件最低要求', () => {
  const pkg = read('app/package.json');
  assert.ok(pkg.version, 'App 有自己的版本号');
  assert.ok(pkg.dshPocket?.minPlugin, 'App 声明插件最低版本');
});

test('共享契约只保留线协议版本，不管产品版本', () => {
  const c = read('contracts/domains/protocol.json');
  assert.ok(c.versions.protocol, '线协议版本留在契约');
  assert.equal(c.versions.minPlugin, undefined, '最低插件版本归 relay 仓');
  assert.equal(c.versions.minRelay, undefined, '最低 relay 版本归插件仓');
  assert.equal(c.versions.minApp, undefined, '最低 App 版本归插件仓');
});

test('握手两端各自读自己清单，不依赖共享最低版本常量', () => {
  const server = readText('server/relay.mjs');
  const client = readText('lib/relay-client.mjs');
  assert.match(server, /server\/package\.json|\.\/package\.json/, 'relay 从自己 package.json 读最低插件版本');
  assert.match(server, /protocol: \{ v: PROTOCOL_VERSION, version:/, 'REGISTERED 带 relay 自己的版本');
  assert.match(client, /evaluateCompatibility/, '插件侧检查 relay 版本');
  assert.doesNotMatch(client, /MIN_RELAY_VERSION.*generated/, '不读共享最低版本常量');
});
