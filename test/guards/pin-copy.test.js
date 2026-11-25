// PIN 文案守卫：自动生成密码的规则只从 lib/pin.mjs 取，不写死位数或轮换节奏。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
