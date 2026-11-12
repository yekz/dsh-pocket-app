// 访问密码生成：长度、字符表、CSPRNG、无重复
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { generatePin, PIN_ALPHABET, PIN_LENGTH } from '../lib/pin.mjs';

test('默认长度 16，字符全部落在安全字符表内', () => {
  const pin = generatePin();
  assert.equal(pin.length, PIN_LENGTH);
  assert.equal(PIN_LENGTH, 16, '自动密码默认 16 位');
  for (const ch of pin) assert.ok(PIN_ALPHABET.includes(ch), `非法字符 ${ch}`);
  // 易看错的字符一律不出现
  for (const bad of ['0', 'o', '1', 'l', 'i']) assert.ok(!pin.includes(bad), `不应含 ${bad}`);
});

test('不是纯数字、也不是单一字符重复（弱口令形状）', () => {
  for (let i = 0; i < 50; i++) {
    const pin = generatePin();
    assert.ok(!/^\d+$/.test(pin), '不能是纯数字');
    assert.ok(new Set(pin).size >= 8, '字符多样性下限');
  }
});

test('1000 次生成无重复', () => {
  const seen = new Set();
  for (let i = 0; i < 1000; i++) seen.add(generatePin());
  assert.equal(seen.size, 1000);
});

test('自定义长度可用（测试与将来加长）', () => {
  assert.equal(generatePin(24).length, 24);
  assert.equal(generatePin(0).length, PIN_LENGTH, '非法长度回退默认');
});

test('源码守卫：插件与 CLI 都不再使用 8 位数字密码', () => {
  for (const f of ['../lib/index.js', '../bin/dsh-pocket.mjs']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.ok(!/randomInt\(\s*10_000_000/.test(src), `${f} 不应再用 8 位数字区间`);
    assert.ok(/generatePin\(/.test(src), `${f} 应改用 generatePin()`);
  }
});
