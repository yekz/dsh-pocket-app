// 公网探测超时注释守卫：注释写当前超时值，不能留已被改掉的旧数字。
// 常量本身由逻辑使用方保证；这里只盯注释与常量不漂移。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const lib = read('app/src-tauri/src/lib.rs');
const line = read('app/src-tauri/src/line.rs');

test('lib.rs 不再把公网探测超时写成 1.5 秒', () => {
  assert.doesNotMatch(lib, /1\.5\s*秒/, 'lib.rs 里不能留「1.5 秒」描述公网探测超时');
});

test('line.rs 不再把公网探测超时写成 1500ms', () => {
  assert.doesNotMatch(line, /1500\s*ms/i, 'line.rs 里不能留「1500ms」描述公网探测超时');
});

test('PROBE_TIMEOUT_WAN_MS 当前值是 3000', () => {
  assert.match(lib, /pub const PROBE_TIMEOUT_WAN_MS: u64 = 3000;/, '公网探测超时常量应为 3000ms');
});

test('两处注释都写当前超时值', () => {
  assert.match(lib, /公网探测超时[^\n]*3 秒/, 'lib.rs 常量注释要写 3 秒');
  assert.match(line, /公网 3000ms/, 'line.rs 参数注释要写 3000ms');
});
