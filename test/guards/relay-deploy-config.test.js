// relay 部署与协议阈值守卫：服务端、部署模板、Mac 侧客户端比对同一组事实。
// nginx / .env 模板不能 import JS，由本文件逐字比对；能动态取值的 setup.sh 直接读协议常量。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import * as protocol from '../../lib/relay-protocol.mjs';
import {
  HEARTBEAT_INTERVAL_MS,
  MAX_CONCURRENT_STREAMS,
  MAX_HTTP_PENDING_BYTES,
  MAX_TUNNEL_BUFFERED_BYTES,
  MAX_UPLOAD_BYTES,
  PONG_TIMEOUT_MS,
  RELAY_PORT_BUSY_DEFAULT,
  RELAY_PORT_CONTROL_DEFAULT,
} from '../../lib/relay-protocol.mjs';

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');
const RELAY = read('server/relay.mjs');
const SETUP = read('server/setup.sh');
const ENV_EXAMPLE = read('server/dsh-pocket-relay.env.example');
const NGINX = read('server/nginx-pocket.conf');
const CLIENT = read('lib/relay-client.mjs');
const PROXY = read('lib/proxy.mjs');

function importedFrom(source, spec) {
  const names = new Set();
  const re = /import\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(source)) !== null) {
    if (m[2] !== spec) continue;
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/)[0].trim();
      if (name) names.add(name);
    }
  }
  return names;
}

const FROM_PROTOCOL = importedFrom(RELAY, '../lib/relay-protocol.mjs');

function defaultSymbolOf(envName) {
  const m = new RegExp(`process\\.env\\.${envName}\\s*\\|\\|\\s*([A-Z][A-Z0-9_]*)`).exec(RELAY);
  assert.ok(m, `relay.mjs 的 ${envName} 默认值必须是名为常量的引用，不能再写数字`);
  return m[1];
}

const FROM_CLIENT_PROTOCOL = importedFrom(CLIENT, './relay-protocol.mjs');

function clientConst(name) {
  assert.ok(FROM_CLIENT_PROTOCOL.has(name), `lib/relay-client.mjs 必须从 relay-protocol.mjs 引入 ${name}`);
  return protocol[name];
}

test('relay.mjs 的端口默认值从 relay-protocol.mjs 引入', () => {
  for (const [envName, symbol, expected] of [
    ['RELAY_PORT_BUSY', 'RELAY_PORT_BUSY_DEFAULT', RELAY_PORT_BUSY_DEFAULT],
    ['RELAY_PORT_CONTROL', 'RELAY_PORT_CONTROL_DEFAULT', RELAY_PORT_CONTROL_DEFAULT],
  ]) {
    assert.equal(defaultSymbolOf(envName), symbol, `${envName} 的默认值必须来自 ${symbol}`);
    assert.ok(FROM_PROTOCOL.has(symbol), `relay.mjs 必须从 relay-protocol.mjs 引入 ${symbol}`);
    assert.equal(protocol[symbol], expected, `${symbol} 必须是整数常量`);
  }
});

test('setup.sh 动态读取端口与上传上限，不留过期数字', () => {
  assert.match(SETUP, /read_protocol_constant/, 'setup.sh 必须从 relay-protocol.mjs 读常量');
  for (const symbol of ['RELAY_PORT_BUSY_DEFAULT', 'RELAY_PORT_CONTROL_DEFAULT', 'MAX_UPLOAD_BYTES']) {
    assert.match(SETUP, new RegExp(`read_protocol_constant ${symbol}\\b`), `setup.sh 必须读取 ${symbol}`);
  }
  assert.match(SETUP, /--input-type=module/, '动态读取要按 ESM 加载协议文件');
  const code = SETUP.split('\n').map((line) => line.replace(/#.*$/, '')).join('\n');
  assert.doesNotMatch(code, /\b8790\b/, 'setup.sh 代码里不得再写死 8790');
  assert.doesNotMatch(code, /\b8791\b/, 'setup.sh 代码里不得再写死 8791');
  assert.doesNotMatch(code, /\b268435456\b/, 'setup.sh 代码里不得再写死上传上限');
});

test('env.example 与 nginx 的端口和协议默认值同值', () => {
  assert.match(ENV_EXAMPLE, new RegExp(`^RELAY_PORT_BUSY=${RELAY_PORT_BUSY_DEFAULT}$`, 'm'));
  assert.match(ENV_EXAMPLE, new RegExp(`^RELAY_PORT_CONTROL=${RELAY_PORT_CONTROL_DEFAULT}$`, 'm'));
  const busyPasses = NGINX.match(new RegExp(`proxy_pass http://127\\.0\\.0\\.1:${RELAY_PORT_BUSY_DEFAULT};`, 'g')) ?? [];
  assert.ok(busyPasses.length >= 3, 'nginx 的业务口转发必须全部指向协议里的业务端口');
  assert.match(NGINX, new RegExp(`proxy_pass http://127\\.0\\.0\\.1:${RELAY_PORT_CONTROL_DEFAULT};`));
});

test('心跳间隔与 PONG 超时两端同值', () => {
  assert.equal(clientConst('HEARTBEAT_INTERVAL_MS'), HEARTBEAT_INTERVAL_MS, '两端心跳间隔漂移');
  assert.equal(clientConst('PONG_TIMEOUT_MS'), PONG_TIMEOUT_MS, '两端 PONG 超时漂移');
  for (const symbol of ['HEARTBEAT_INTERVAL_MS', 'PONG_TIMEOUT_MS']) {
    assert.ok(FROM_PROTOCOL.has(symbol), `relay.mjs 必须从 relay-protocol.mjs 引入 ${symbol}`);
  }
  assert.match(RELAY, /\}, HEARTBEAT_INTERVAL_MS\);/);
  assert.match(RELAY, new RegExp(`> PONG_TIMEOUT_MS`));
});

test('缓冲 / 待发 / 并发上限两端同值', () => {
  assert.equal(clientConst('MAX_TUNNEL_BUFFERED_BYTES'), MAX_TUNNEL_BUFFERED_BYTES, '隧道缓冲上限漂移');
  assert.equal(clientConst('MAX_HTTP_PENDING_BYTES'), MAX_HTTP_PENDING_BYTES, '待发上限漂移');
  assert.equal(clientConst('MAX_CONCURRENT_STREAMS'), MAX_CONCURRENT_STREAMS, '并发上限漂移');
  for (const symbol of ['MAX_TUNNEL_BUFFERED_BYTES', 'MAX_HTTP_PENDING_BYTES', 'MAX_CONCURRENT_STREAMS']) {
    assert.ok(FROM_PROTOCOL.has(symbol), `relay.mjs 必须从 relay-protocol.mjs 引入 ${symbol}`);
  }
  assert.match(RELAY, /queueBytes > MAX_HTTP_PENDING_BYTES/);
  assert.match(RELAY, /MAX_TUNNEL_BUFFERED_BYTES \/ 2/);
  assert.match(RELAY, /tunnel\.streams\.size >= MAX_CONCURRENT_STREAMS/);
});

test('上传上限与 env / nginx 的字节数同值', () => {
  assert.ok(FROM_PROTOCOL.has('MAX_UPLOAD_BYTES'), 'relay.mjs 必须从 relay-protocol.mjs 引入上传上限');
  assert.match(RELAY, /RELAY_MAX_UPLOAD \|\| MAX_UPLOAD_BYTES/);
  const envUpload = /^RELAY_MAX_UPLOAD=(\d+)$/m.exec(ENV_EXAMPLE);
  assert.ok(envUpload, 'env.example 必须有上传上限');
  assert.equal(Number(envUpload[1]), MAX_UPLOAD_BYTES, 'env.example 的上传上限与协议漂移');
  const nginxUpload = /client_max_body_size\s+(\d+)m;/i.exec(NGINX);
  assert.ok(nginxUpload, 'nginx 必须有 client_max_body_size');
  assert.equal(Number(nginxUpload[1]) * 1024 * 1024, MAX_UPLOAD_BYTES, 'nginx 的上传上限与协议漂移');
});

test('Mac 侧客户端不再自带协议阈值的第二份定义', () => {
  for (const local of [
    'const HEARTBEAT_INTERVAL_MS =',
    'const PONG_TIMEOUT_MS =',
    'const MAX_TUNNEL_BUFFERED_BYTES =',
    'const MAX_HTTP_RESPONSE_PENDING_BYTES =',
    'const MAX_CONCURRENT_HTTP =',
  ]) {
    assert.ok(!CLIENT.includes(local), `relay-client.mjs 不应再定义 ${local}`);
  }
  assert.doesNotMatch(CLIENT, /MAX_HTTP_PENDING_BYTES」/, '注释不应引用本文件不存在的常量名');
});

test('nginx 的缓存旁路 cookie 名与契约生成物同值', () => {
  const cookie = /export const TOKEN_COOKIE = "([^"]+)"/.exec(read('lib/generated/contracts.mjs'));
  assert.ok(cookie, '契约生成物要有 TOKEN_COOKIE 常量');
  assert.match(PROXY, /import \{[^}]*\bTOKEN_COOKIE\b[^}]*\} from '\.\/generated\/contracts\.mjs'/, '代理必须引用生成常量');
  const names = [...NGINX.matchAll(/\$cookie_([A-Za-z0-9_]+)/g)].map((m) => m[1]);
  assert.ok(names.length > 0, 'nginx 配置里要有 cookie 旁路标记');
  for (const name of names) {
    assert.equal(name, cookie[1], `nginx 的 cookie 名 ${name} 与 TOKEN_COOKIE 漂移`);
  }
  assert.match(NGINX, new RegExp(`map\\s+\\$cookie_${cookie[1]}\\b`), '缓存旁路的 map 必须用同一个 cookie 名');
});
