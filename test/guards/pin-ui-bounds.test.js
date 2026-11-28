// UI 层自定义 PIN 长度边界守卫（ADR-009）：输入框属性、提示文案与登录页属性都引用契约常量。
// 服务端校验边界由 pin-copy.test.js 覆盖；本文件只钉 UI 层消费方。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (p) => readFileSync(join(root, p), 'utf8');
const pinContract = JSON.parse(read('contracts/domains/pin.json'));
const pinMin = pinContract.minLength;
const pinMax = pinContract.maxLength;
const api = await import(pathToFileURL(join(root, 'client/api.js')).href);

test('client/api.js 从 ./contracts.generated.js 导入长度边界常量', () => {
  const src = read('client/api.js');
  assert.ok(
    /import\s*\{(?=[^}]*\bMIN_LENGTH\b)(?=[^}]*\bMAX_LENGTH\b)[^}]*\}\s*from\s*'\.\/contracts\.generated\.js'/.test(src),
    'client/api.js 必须从 ./contracts.generated.js 同时导入 MIN_LENGTH 与 MAX_LENGTH',
  );
});

test('client/api.js 对外导出 MIN_LENGTH 与 MAX_LENGTH', () => {
  assert.equal(typeof api.MIN_LENGTH, 'number', 'client/api.js 必须导出 MIN_LENGTH');
  assert.equal(typeof api.MAX_LENGTH, 'number', 'client/api.js 必须导出 MAX_LENGTH');
});

test('client/api.js 导出的自定义 PIN 边界等于契约值', () => {
  assert.equal(api.MIN_LENGTH, pinMin, 'MIN_LENGTH 应等于契约 minLength');
  assert.equal(api.MAX_LENGTH, pinMax, 'MAX_LENGTH 应等于契约 maxLength');
});

test('契约域 pin.json 的 minLength 与 maxLength 与 client/api.js 导出一致', () => {
  const pin = JSON.parse(read('contracts/domains/pin.json'));
  assert.equal(pin.minLength, api.MIN_LENGTH, 'pin.json 的 minLength 必须等于 client/api.js 的 MIN_LENGTH');
  assert.equal(pin.maxLength, api.MAX_LENGTH, 'pin.json 的 maxLength 必须等于 client/api.js 的 MAX_LENGTH');
});

const indexSrc = read('client/index.jsx');

test('index.jsx 自定义 PIN 输入框不写死长度字面量', () => {
  assert.ok(!/minLength\s*:\s*8\b/.test(indexSrc), '输入框 minLength 不应写死 8');
  assert.ok(!/maxLength\s*:\s*64\b/.test(indexSrc), '输入框 maxLength 不应写死 64');
});

test('index.jsx 自定义 PIN 输入框的长度属性引用 MIN_LENGTH 与 MAX_LENGTH', () => {
  assert.ok(/minLength\s*:\s*MIN_LENGTH\b/.test(indexSrc), '输入框 minLength 必须引用 MIN_LENGTH');
  assert.ok(/maxLength\s*:\s*MAX_LENGTH\b/.test(indexSrc), '输入框 maxLength 必须引用 MAX_LENGTH');
});

test('index.jsx 自定义 PIN 注释不再写死 8–64 位', () => {
  assert.ok(!/8\s*[–—-]\s*64\s*位/.test(indexSrc), '注释不应写死 8–64 位');
});

const locales = read('client/pocket-locales.js');
const zhSection = locales.slice(locales.indexOf('export const zh'), locales.indexOf('export const en'));
const enSection = locales.slice(locales.indexOf('export const en'));
const customizingLine = (section) => {
  const line = section.split('\n').find((l) => /['"]customizing['"]\s*:/.test(l));
  assert.ok(line, '找不到 customizing 文案行');
  return line;
};

test('中文 customizing 文案不再写死 8–64 位', () => {
  assert.doesNotMatch(customizingLine(zhSection), /8\s*[–—-]\s*64\s*位/, '中文 customizing 不应写死 8–64 位');
});

test('中文 customizing 文案用 MIN_LENGTH 与 MAX_LENGTH 插值', () => {
  const line = customizingLine(zhSection);
  assert.match(line, /\$\{MIN_LENGTH\}/, '中文 customizing 必须插值 ${MIN_LENGTH}');
  assert.match(line, /\$\{MAX_LENGTH\}/, '中文 customizing 必须插值 ${MAX_LENGTH}');
});

test('英文 customizing 文案不再写死 8–64 chars', () => {
  assert.doesNotMatch(customizingLine(enSection), /8\s*[–—-]\s*64\s*chars/, '英文 customizing 不应写死 8–64 chars');
});

test('英文 customizing 文案用 MIN_LENGTH 与 MAX_LENGTH 插值', () => {
  const line = customizingLine(enSection);
  assert.match(line, /\$\{MIN_LENGTH\}/, '英文 customizing 必须插值 ${MIN_LENGTH}');
  assert.match(line, /\$\{MAX_LENGTH\}/, '英文 customizing 必须插值 ${MAX_LENGTH}');
});

const proxySrc = read('lib/proxy.mjs');

test('proxy.mjs 不再写死 minlength="8" 与 maxlength="64"', () => {
  assert.ok(!/minlength\s*=\s*["']8["']/.test(proxySrc), '登录页 minlength 不应写死 8');
  assert.ok(!/maxlength\s*=\s*["']64["']/.test(proxySrc), '登录页 maxlength 不应写死 64');
});

test('proxy.mjs 登录页密码框用 MIN_LENGTH 与 MAX_LENGTH 插值', () => {
  const line = proxySrc.split('\n').find((l) => l.includes('id="current-password"'));
  assert.ok(line, '找不到登录页密码输入框');
  assert.match(line, /\$\{MIN_LENGTH\}/, '登录页密码框必须插值 ${MIN_LENGTH}');
  assert.match(line, /\$\{MAX_LENGTH\}/, '登录页密码框必须插值 ${MAX_LENGTH}');
});

test('proxy.mjs 从 ./generated/contracts.mjs 导入 MIN_LENGTH 与 MAX_LENGTH', () => {
  assert.ok(
    /import\s*\{(?=[^}]*\bMIN_LENGTH\b)(?=[^}]*\bMAX_LENGTH\b)[^}]*\}\s*from\s*'\.\/generated\/contracts\.mjs'/.test(proxySrc),
    'proxy.mjs 必须从 ./generated/contracts.mjs 同时导入 MIN_LENGTH 与 MAX_LENGTH',
  );
});
