// 测试专用等待门闩的守卫（铁律 2：先红后绿）。
// 两类等待允许在测试里缩短，但生产默认必须钉死：
//   1. relay-client 重连退避初值 1000ms（防重连风暴，见安全审计 F4）。
//   2. artifacts hub touch 防抖 300ms（避开一回合内多条事件重复构建）。
// 门闩必须是 TEST 专用环境变量且校验正整数，防止生产误配把等待改短。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readSrc = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const relayClient = readSrc('lib/relay-client.mjs');
const artifacts = readSrc('lib/artifacts.mjs');

test('重连退避生产默认 1000ms 且门闩为 TEST 专用正整数', () => {
  assert.match(relayClient, /DSH_POCKET_TEST_RELAY_BACKOFF_MS/, '必须有测试专用退避门闩');
  assert.match(relayClient, /PROD_INITIAL_BACKOFF_MS\s*=\s*1000;/, '生产默认退避必须仍是 1000ms');
  assert.match(relayClient, /Number\.isInteger/, '门闩值必须是整数');
  assert.match(relayClient, /TEST_RELAY_BACKOFF[^;]*>\s*0/, '门闩值必须为正');
});

test('touch 防抖生产默认 300ms 且门闩为 TEST 专用正整数', () => {
  assert.match(artifacts, /DSH_POCKET_TEST_ARTIFACTS_DEBOUNCE_MS/, '必须有测试专用防抖门闩');
  assert.match(artifacts, /PROD_TOUCH_DEBOUNCE_MS\s*=\s*300;/, '生产默认防抖必须仍是 300ms');
  assert.match(artifacts, /Number\.isInteger/, '门闩值必须是整数');
});
