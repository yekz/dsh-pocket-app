// ADR-015 / ADR-016 · PIN 边界测试契约跟随的元守卫。
// 被测的三份测试只验证「实现跟随契约」，不得把当前契约值 8/64 写进断言。
// 本文件只读测试源码，不 import 被测测试文件，避免守卫反过来依赖被守卫的文件。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { MIN_LENGTH, MAX_LENGTH } from '../../lib/generated/contracts.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (p) => readFileSync(join(root, p), 'utf8');

const uiBoundsSrc = read('test/guards/pin-ui-bounds.test.js');
const proxyTestSrc = read('test/proxy.test.js');
const settingsTestSrc = read('test/settings.test.js');

test('pin-ui-bounds.test.js 从 pin.json 或 contracts.generated.js 读取长度边界', () => {
  const readsPinJson = /['"]contracts\/domains\/pin\.json['"]/.test(uiBoundsSrc);
  const readsGenerated =
    /['"][^'"]*client\/contracts\.generated\.js['"]/.test(uiBoundsSrc) ||
    /import\s*\([^)]*contracts\.generated\.js/.test(uiBoundsSrc);
  const hasLowerKeys = /\bminLength\b/.test(uiBoundsSrc) && /\bmaxLength\b/.test(uiBoundsSrc);
  const hasUpperNames = /\bMIN_LENGTH\b/.test(uiBoundsSrc) && /\bMAX_LENGTH\b/.test(uiBoundsSrc);
  assert.ok(
    (readsPinJson && hasLowerKeys) || (readsGenerated && hasUpperNames),
    'pin-ui-bounds.test.js 必须从 pin.json 读 minLength/maxLength，或从 contracts.generated.js 读 MIN_LENGTH/MAX_LENGTH',
  );
});

test('pin-ui-bounds.test.js 不再把导出边界与写死数字比对', () => {
  const hardcode = /\bassert\s*\.\s*(?:equal|strictEqual)\s*\(\s*api\s*\.\s*(?:MIN_LENGTH|MAX_LENGTH)\s*,\s*\d+\b/;
  assert.doesNotMatch(
    uiBoundsSrc,
    hardcode,
    'pin-ui-bounds.test.js 不得写 assert.equal(api.MIN_LENGTH, 8) 这类断言，期望值必须来自契约',
  );
});

test('proxy.test.js 用 MIN_LENGTH 与 MAX_LENGTH 拼出登录页长度期望', () => {
  const boundBuilders = [
    ...proxyTestSrc.matchAll(/`([^`]*)`/g),
    ...proxyTestSrc.matchAll(/new\s+RegExp\s*\(([^)]*)\)/gs),
  ].map((match) => match[1]);
  assert.ok(
    boundBuilders.some((fragment) => /\bMIN_LENGTH\b/.test(fragment) && /\bMAX_LENGTH\b/.test(fragment)),
    'proxy.test.js 必须在模板字面量或 RegExp 中同时引用 MIN_LENGTH 与 MAX_LENGTH，从契约拼出长度期望',
  );
});

test('proxy.test.js 不再写死 minlength="8" maxlength="64"', () => {
  assert.doesNotMatch(
    proxyTestSrc,
    /minlength\s*=\s*["']8["']\s+maxlength\s*=\s*["']64["']/,
    'proxy.test.js 不得写死 minlength="8" maxlength="64"，登录页长度期望必须跟随契约',
  );
});

test('proxy.test.js 从生成物导入 MIN_LENGTH 与 MAX_LENGTH', () => {
  assert.match(
    proxyTestSrc,
    /import\s*\{[^}]*\bMIN_LENGTH\b[^}]*\bMAX_LENGTH\b[^}]*\}\s*from\s*['"][^'"]*generated\/contracts\.mjs['"]/,
    'proxy.test.js 必须从生成物 import MIN_LENGTH 与 MAX_LENGTH，否则模板里的标识符未定义',
  );
});

test('settings.test.js 从生成物导入 MIN_LENGTH 与 MAX_LENGTH', () => {
  const importsFromContracts = (name) =>
    new RegExp(
      `import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*['"][^'"]*generated/contracts\\.mjs['"]`,
    ).test(settingsTestSrc);
  assert.ok(
    importsFromContracts('MIN_LENGTH') && importsFromContracts('MAX_LENGTH'),
    'settings.test.js 必须从生成物 import MIN_LENGTH 与 MAX_LENGTH，导入顺序与引号不限',
  );
});

test('settings.test.js 不再写死边界派生值', () => {
  assert.doesNotMatch(
    settingsTestSrc,
    /\/\s*8\s*(?:–|-)\s*64\s*位/,
    'settings.test.js 不得写死 /8–64 位/ 这类错误文案正则，边界须由 MIN_LENGTH/MAX_LENGTH 拼出',
  );
  assert.doesNotMatch(
    settingsTestSrc,
    /\.repeat\s*\(\s*(?:21|64|65)\s*\)/,
    'settings.test.js 不得写死 repeat(21/64/65) 这类边界夹具，长度须由 MAX_LENGTH 派生',
  );
  assert.match(
    settingsTestSrc,
    /assert\s*\.\s*(?:equal|strictEqual|ok)\s*\(\s*longPin\s*\.\s*length\s*(?:,|===?)\s*MAX_LENGTH\b/,
    'settings.test.js 的 longPin.length 断言必须用 MAX_LENGTH 作期望值',
  );
});

// 行为锚点：基准值从生成物读取，只验类型为有限正整数，不在守卫里复制 8/64。
test('契约生成物的 MIN_LENGTH 是有限正整数', () => {
  assert.ok(
    Number.isSafeInteger(MIN_LENGTH) && MIN_LENGTH > 0,
    `MIN_LENGTH 必须是有限正整数，实际为 ${MIN_LENGTH}`,
  );
});

test('契约生成物的 MAX_LENGTH 是有限正整数', () => {
  assert.ok(
    Number.isSafeInteger(MAX_LENGTH) && MAX_LENGTH > 0,
    `MAX_LENGTH 必须是有限正整数，实际为 ${MAX_LENGTH}`,
  );
});
