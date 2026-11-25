// 消费端必须引用生成常量，不再手抄契约事实。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (p) => readFileSync(`${root}/${p}`, 'utf8');

test('lib 共享常量来自契约生成物', () => {
  const src = read('lib/protocol-constants.mjs');
  assert.match(src, /generated\/contracts\.mjs/, '应引用生成常量');
  assert.doesNotMatch(src, /nodekey:\[0-9a-f\]\{64\}/, '不再写 nodekey 正则字面量');
  assert.doesNotMatch(src, /=\s*4\s*\*\s*1024\s*\*\s*1024/, '不再写图片上限字面量');
  assert.doesNotMatch(src, /=\s*20000/, '不再写心跳字面量');
});

test('relay 协议常量来自契约生成物', () => {
  const src = read('lib/relay-protocol.mjs');
  assert.match(src, /generated\/contracts\.mjs/, '应引用生成常量');
  assert.doesNotMatch(src, /=\s*879[01]/, '不再写 relay 端口字面量');
  assert.doesNotMatch(src, /=\s*new Set\(\['GET'/, '不再写允许方法字面量');
});

test('client 通过自己的生成副本取常量，不跨层 import lib', () => {
  const src = read('client/api.js');
  assert.match(src, /contracts\.generated\.js/, 'client 应引用自己的生成副本');
  assert.doesNotMatch(src, /\.\.\/lib\//, 'client 不得 import lib');
  for (const needle of ["'/dsh-pocket'", "'/__dsh-pocket/logout'", "'dsh-pocket.layout'", '= 1023']) {
    assert.ok(!src.includes(needle), `client/api.js 不应再写 ${needle}`);
  }
});

test('PIN 规则来自契约生成物', () => {
  const src = read('lib/pin.mjs');
  assert.match(src, /generated\/contracts\.mjs/, '应引用生成常量');
  assert.doesNotMatch(src, /'abcdefghjkmnpqrstuvwxyz23456789'/, '不再写字符表字面量');
  assert.doesNotMatch(src, /=\s*16\s*;/, '不再写生成长度字面量');
});

test('Kotlin 消费端引用 GeneratedContracts', () => {
  const relay = read('app/src-tauri/android/native/LineRelay.kt');
  assert.match(relay, /GeneratedContracts\.TOKEN_COOKIE/, 'cookie 名应来自生成常量');
  assert.doesNotMatch(relay, /=\s*"dsh_pocket_token"/, '不再写 cookie 名字面量');
  const right = read('app/src-tauri/android/native/RightDrawerView.kt');
  assert.match(right, /GeneratedContracts\.PREVIEW_EXTENSIONS/, '预览扩展名应来自生成常量');
  assert.doesNotMatch(right, /"dockerfile"/, '不再写扩展名字面量');
});
