// L-6：退出登录按钮硬编码中文，没走 i18n 词典。
// 验收：zh/en 都含 logout key，源码不再出现 "退出登录" 字符串字面量且改用 t('logout')。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { zh, en } = await import('../client/pocket-locales.js');
const src = readFileSync(new URL('../client/index.jsx', import.meta.url), 'utf8');

test('pocket 词典：zh/en 都含 logout key', () => {
  assert.ok(Object.hasOwn(zh, 'logout'), 'zh 词典缺少 logout key');
  assert.ok(Object.hasOwn(en, 'logout'), 'en 词典缺少 logout key');
});

test('退出登录按钮用 t(logout)，不再硬编码中文字符串', () => {
  assert.equal(/['"]退出登录['"]/.test(src), false, 'index.jsx 仍有 "退出登录" 字符串字面量');
  assert.match(src, /t\('logout'\)/, '退出登录按钮应调用 t(\'logout\')');
});
