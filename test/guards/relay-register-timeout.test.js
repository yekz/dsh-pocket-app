// 注册窗口是安全控制 F4（docs/安全/2026-11-12-自建中转安全审计.md）：
// 隧道连上后 5 秒内未 register 必须断开。测试为免真等 5 秒开了注入门闩，
// 但生产默认绝不能被改短，门闩也必须双重条件（NODE_ENV=test + 正整数）。
// 这条守卫钉住两件事，防止「为了测试快」把安全窗口一起拆掉。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readF4 = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const relay = readF4('server/relay.mjs');

test('生产注册窗口仍为 5000ms（F4 安全控制不被测试优化削弱）', () => {
  assert.match(relay, /: 5_000;/, '注册窗口的生产兜底值必须仍是 5000ms');
  assert.match(relay, /const REGISTER_TIMEOUT_MS =/, '必须保留具名常量，不允许散落魔数');
});

test('测试注入门闩必须同时校验 NODE_ENV=test 与正整数', () => {
  assert.match(relay, /process\.env\.NODE_ENV === 'test'/, '必须检查 NODE_ENV=test');
  assert.match(relay, /Number\.isInteger\(TEST_REGISTER_TIMEOUT_MS\)/, '注入值必须是整数');
  assert.match(relay, /TEST_REGISTER_TIMEOUT_MS > 0/, '注入值必须为正');
});
