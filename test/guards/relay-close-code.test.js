// ADR-007 · relay 背压关闭码单源守卫。
// 常量只在 relay-protocol 定义；两端实现只 import，不写 1009 调用字面量。
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (p) => readFileSync(`${root}/${p}`, 'utf8');

// 只取 import 块内容：符号若只在 writeUInt16BE / close 调用处出现，不算引入共享常量。
const protocolImport = (src) =>
  /import\s*\{([\s\S]*?)\}\s*from\s*['"][^'"]*relay-protocol\.mjs['"]/.exec(src)?.[1] ?? '';

// 只匹配代码调用形式；注释里描述 1009 的文字不算写死。
const CLOSE_CODE_LITERALS = [
  /writeUInt16BE\(\s*1009\s*,/,
  /\.close\(\s*1009\s*,/,
];

test('relay-protocol 导出背压关闭码常量，值为 WS 协议码 1009', async () => {
  const protocol = await import(pathToFileURL(`${root}/lib/relay-protocol.mjs`).href);
  assert.equal(protocol.WS_BACKPRESSURE_CLOSE_CODE, 1009,
    'relay-protocol 必须导出 WS_BACKPRESSURE_CLOSE_CODE，且值必须是 1009');
});

test('relay-client 从 relay-protocol 引入背压关闭码常量', () => {
  assert.match(protocolImport(read('lib/relay-client.mjs')), /\bWS_BACKPRESSURE_CLOSE_CODE\b/,
    'lib/relay-client.mjs 必须在 relay-protocol 的 import 块中引入 WS_BACKPRESSURE_CLOSE_CODE');
});

test('server relay 从 relay-protocol 引入背压关闭码常量', () => {
  assert.match(protocolImport(read('server/relay.mjs')), /\bWS_BACKPRESSURE_CLOSE_CODE\b/,
    'server/relay.mjs 必须在 relay-protocol 的 import 块中引入 WS_BACKPRESSURE_CLOSE_CODE');
});

test('relay-client 不再写死 1009 关闭码字面量', () => {
  const src = read('lib/relay-client.mjs');
  for (const re of CLOSE_CODE_LITERALS) {
    assert.doesNotMatch(src, re, `lib/relay-client.mjs 不得再出现 ${re} 形式的 1009 关闭码`);
  }
});

test('server relay 不再写死 1009 关闭码字面量', () => {
  const src = read('server/relay.mjs');
  for (const re of CLOSE_CODE_LITERALS) {
    assert.doesNotMatch(src, re, `server/relay.mjs 不得再出现 ${re} 形式的 1009 关闭码`);
  }
});
