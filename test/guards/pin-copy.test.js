// PIN 文案守卫：自动密码位数来自契约生成物（经 lib/pin.mjs），文案不写死位数或轮换节奏。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GENERATED_LENGTH } from '../../lib/generated/contracts.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (p) => readFileSync(join(root, p), 'utf8');

test('CLI 帮助文案引用 PIN_LENGTH，不把自动密码写成 8 位', () => {
  const src = read('bin/dsh-pocket.mjs');
  assert.doesNotMatch(src, /随机生成一个 8 位访问密码/, '不应写死自动密码位数');
  assert.match(src, /随机生成一个 \$\{PIN_LENGTH\} 位/, '应从 PIN_LENGTH 取值');
  assert.match(src, /import \{[^}]*\bPIN_LENGTH\b[^}]*\} from '\.\.\/lib\/pin\.mjs'/, '应导入权威常量');
});

test('插件注释不写死自动密码位数，也不写每次开启公网轮换', () => {
  const src = read('lib/index.js');
  assert.doesNotMatch(src, /各自 8 位/, '不应写死公网/局域网密码位数');
  assert.doesNotMatch(src, /默认 PIN 为 8 位数字/, '自动密码不是 8 位数字');
  assert.doesNotMatch(src, /换新随机 8 位值/, '不应写死重置后的密码位数');
  assert.doesNotMatch(src, /每次开启公网时轮换/, '公网密码不自动轮换');
  assert.match(src, /\bPIN_LENGTH\b/, '位数应引用权威常量');
});

test('设置与代理注释不再描述 8 位自动密码', () => {
  for (const file of ['lib/settings.mjs', 'lib/proxy.mjs']) {
    const src = read(file);
    assert.doesNotMatch(src, /8 位数字密码|输 8 位密码|穷举 8 位 PIN/, `${file} 不应写死 8 位自动密码`);
  }
});

test('英文 README 与中文一致：16 位字母数字、公网密码不自动轮换', () => {
  const en = read('README.en.md');
  assert.doesNotMatch(en, /8-digit random PIN rotated on every tunnel start/, '旧文案已失效');
  assert.doesNotMatch(en, /8-character PIN/, '局域网密码位数已变更');
  assert.match(en, /16-character alphanumeric PIN/, '应写当前默认密码');
  assert.match(en, /\*\*not auto-rotated\*\*/, '公网密码不自动轮换');
});

test('中英 resetBody 的自动密码位数取自 GENERATED_LENGTH，不写死 8 位', () => {
  const src = read('client/pocket-locales.js');
  const zhSection = src.slice(src.indexOf('export const zh'), src.indexOf('export const en'));
  const enSection = src.slice(src.indexOf('export const en'));
  const resetBodyOf = (section) => {
    const m = section.match(/['"]resetBody['"]:\s*'((?:[^'\\]|\\.)*)'/);
    assert.ok(m, '找不到 resetBody 文案');
    return m[1];
  };
  const zhBody = resetBodyOf(zhSection);
  const enBody = resetBodyOf(enSection);

  assert.doesNotMatch(zhBody, /随机 8 位/, '中文 resetBody 不应写死随机 8 位');
  assert.match(zhBody, new RegExp(`随机 ${GENERATED_LENGTH} 位`), `中文 resetBody 应写随机 ${GENERATED_LENGTH} 位`);
  assert.doesNotMatch(enBody, /8-character/, '英文 resetBody 不应写死 8-character');
  assert.match(enBody, new RegExp(`${GENERATED_LENGTH}-character`), `英文 resetBody 应写 ${GENERATED_LENGTH}-character`);
});

test('CLI 自定义密码最短长度取自 MIN_LENGTH，不写死 8', () => {
  const src = read('bin/dsh-pocket.mjs');
  assert.match(src, /MIN_PIN_LENGTH\s*=\s*MIN_LENGTH/, '自定义密码最短长度应使用契约常量 MIN_LENGTH');
  assert.match(src, /import \{[^}]*\bMIN_LENGTH\b[^}]*\} from '\.\.\/lib\/generated\/contracts\.mjs'/, '应从 ../lib/generated/contracts.mjs 导入 MIN_LENGTH');
  assert.doesNotMatch(src, /MIN_PIN_LENGTH\s*=\s*8\b/, '不应写死 MIN_PIN_LENGTH = 8');
});

test('自定义 PIN 校验文案的长度边界取自契约常量', () => {
  const src = read('lib/index.js');
  // 取整行而非从「密码必须是」起，才能覆盖模板插值时行首的反引号。
  const msg = src.match(/^[^\n]*密码必须是[^\n]*PIN must be[^\n]*$/m);
  assert.ok(msg, '找不到自定义 PIN 校验错误文案');
  const errText = msg[0];
  assert.doesNotMatch(errText, /8[–—-]64 (?:位|characters)/, '错误文案不应写死 8–64 位或 8–64 characters');
  const usesTemplate = /\$\{MIN_LENGTH\}[^\n]*\$\{MAX_LENGTH\}/.test(errText)
    && /`[^`]*密码必须是/.test(errText);
  const usesConcat = /MIN_LENGTH[^\n]*MAX_LENGTH/.test(errText) && /'\s*\+\s*MIN_LENGTH/.test(errText);
  assert.ok(usesTemplate || usesConcat, '错误文案应由 MIN_LENGTH 与 MAX_LENGTH 拼接（模板插值或字符串拼接均可）');
  assert.match(src, /import \{(?=[^}]*\bMIN_LENGTH\b)(?=[^}]*\bMAX_LENGTH\b)[^}]*\} from '\.\/pin\.mjs'/, '应从 ./pin.mjs 导入 MIN_LENGTH 与 MAX_LENGTH');
});
