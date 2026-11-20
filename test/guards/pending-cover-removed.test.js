// 结构守卫：原生切网页不再显示「点一下跳过」过渡盖层。
// 用户明确要求整体去掉盖层，代价是恢复一帧首页闪烁；这里钉住盖层不再回来。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const proxy = read('lib/proxy.mjs');
const rust = read('app/src-tauri/src/lib.rs');

test('代理不再注入 pending 盖层', () => {
  assert.doesNotMatch(proxy, /PENDING_COVER_SHIM/, '盖层脚本要删掉');
  assert.doesNotMatch(proxy, /点一下跳过/, '盖层提示文案要删掉');
  assert.doesNotMatch(proxy, /__dshPocketReveal/, '揭盖钩子要删掉');
  assert.doesNotMatch(proxy, /PENDING_PARAM/, 'pending 参数常量要删掉');
});

test('DEFAULT_INJECT 不再含盖层', () => {
  const line = proxy.split('\n').find((l) => l.includes('export const DEFAULT_INJECT'));
  assert.ok(line, '找不到 DEFAULT_INJECT');
  assert.doesNotMatch(line, /PENDING_COVER_SHIM/, '注入链不能再拼进盖层');
});

test('壳侧不再拼 pending 参数也不再调揭盖', () => {
  assert.ok(!rust.includes('dsh-pocket-pending'), '导航 URL 不再带 pending');
  assert.ok(!rust.includes('__dshPocketReveal'), '不再调揭盖钩子');
});
