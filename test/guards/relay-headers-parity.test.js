// relay 跨端契约守卫：逐跳头名单、允许方法、路径与 IP 判定只能有一个权威定义。
// server 端的 sanitizeInbound 与 lib 端的 buildUpstreamHeaders 函数体不同，
// 但四个事实必须共用 lib/relay-protocol.mjs，避免两端各自漂移。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  ALLOWED_METHODS,
  HOP_BY_HOP,
  isIpLiteral,
  isSafePath,
} from '../../lib/relay-protocol.mjs';

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');
const RELAY = read('server/relay.mjs');
const HEADERS = read('lib/relay-headers.mjs');
const FORWARDER = read('lib/tailcat-forwarder.mjs');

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

test('server/relay.mjs 不再自带第二份逐跳头 / 方法 / 路径 / IP 定义', () => {
  for (const needle of [
    'const HOP_BY_HOP =',
    'const ALLOWED_METHODS =',
    'function isSafePath',
    'function isIpLiteral',
  ]) {
    assert.equal(RELAY.includes(needle), false, `server/relay.mjs 不得再定义 ${needle}`);
  }
});

test('server 与 lib/relay-headers 都从 relay-protocol.mjs 引入四个事实', () => {
  const facts = ['HOP_BY_HOP', 'ALLOWED_METHODS', 'isSafePath', 'isIpLiteral'];
  const fromServer = importedFrom(RELAY, '../lib/relay-protocol.mjs');
  const fromHeaders = importedFrom(HEADERS, './relay-protocol.mjs');
  for (const name of facts) {
    assert.ok(fromServer.has(name), `server/relay.mjs 必须从 relay-protocol.mjs 引入 ${name}`);
    assert.ok(fromHeaders.has(name), `lib/relay-headers.mjs 必须从 relay-protocol.mjs 引入 ${name}`);
  }
  assert.doesNotMatch(
    HEADERS,
    /const HOP_BY_HOP =|const ALLOWED_METHODS =|function isSafePath\(|function isIpLiteral\(/,
    'relay-headers.mjs 只做再导出与头重建，不再自带四个事实',
  );
});

test('relay-headers 再导出的判定函数就是权威实现', async () => {
  const headers = await import('../../lib/relay-headers.mjs');
  assert.equal(headers.isSafePath, isSafePath, 'Mac 侧必须直接复用权威 isSafePath');
  assert.equal(headers.isIpLiteral, isIpLiteral, 'Mac 侧必须直接复用权威 isIpLiteral');
  assert.equal(headers.HOP_BY_HOP, HOP_BY_HOP, 'Mac 侧必须直接复用权威逐跳头名单');
  assert.equal(headers.ALLOWED_METHODS, ALLOWED_METHODS, 'Mac 侧必须直接复用权威方法集合');
});

test('允许方法与逐跳头名单保持权威集合的内容', () => {
  assert.deepEqual(
    [...ALLOWED_METHODS].sort(),
    ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'PATCH', 'POST', 'PUT'],
    '允许方法必须仍是七种，CONNECT/TRACE 不放行',
  );
  for (const name of [
    'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection',
    'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'expect',
    'sec-websocket-extensions', 'sec-websocket-key', 'sec-websocket-version',
    'sec-websocket-protocol', 'sec-websocket-accept',
  ]) {
    assert.ok(HOP_BY_HOP.has(name), `逐跳头名单缺少 ${name}`);
  }
});

test('///x 与超长路径两端同判为非法', () => {
  assert.equal(isSafePath('///x'), false, '以 // 开头的路径不能当 origin-form 用');
  assert.equal(isSafePath(`/${'a'.repeat(9000)}`), false, '超过 8192 字符的路径必须拒绝');
  assert.equal(isSafePath('/api/x?y=1'), true, '正常路径不能误伤');
  const uses = RELAY.match(/isSafePath\(path\)/g) ?? [];
  assert.ok(uses.length >= 2, '业务口 HTTP 与 WS 两条路都要走共享 isSafePath');
});

test('IPv4-mapped IPv6 两端同判为合法 IP 字面量', () => {
  assert.equal(isIpLiteral('::ffff:192.168.1.1'), true, 'nginx 双栈监听会注入这种地址');
  assert.equal(isIpLiteral('192.168.1.1'), true);
  assert.equal(isIpLiteral('evil.example.com'), false, '域名不能冒充 IP');
  assert.match(RELAY, /isIpLiteral\(fromNginx\)/, '控制口与业务口的 IP 判定要走共享函数');
});

test('tailcat forwarder 复用权威逐跳头名单，只声明自己的增量', () => {
  assert.ok(importedFrom(FORWARDER, './relay-headers.mjs').has('HOP_BY_HOP'), 'forwarder 必须引用权威名单');
  assert.match(FORWARDER, /\.\.\.RELAY_HOP_BY_HOP/, '名单必须由权威集合展开');
  assert.doesNotMatch(FORWARDER, /'proxy-authenticate'/, '不应再抄一份完整名单');
  const block = /const HOP_BY_HOP = new Set\(\[([\s\S]*?)\]\)/.exec(FORWARDER);
  assert.ok(block, 'forwarder 里要保留自己的增量名单供本守卫比对');
  const names = [...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(names.filter((name) => name !== 'content-length'), [], '只允许 content-length 这一项增量');
});
