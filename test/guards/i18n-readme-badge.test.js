// README 页头 i18n 徽章：语言数必须与 README 份数一致。
// 加语言页时只加 README，不改徽章会被本守卫拦下。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const readmes = readdirSync(ROOT).filter((f) => /^README(?:-[a-z]+)?\.md$/.test(f)).sort();
const badge = (n) => `<img src="https://img.shields.io/badge/i18n-${n}%20languages-blue" alt="i18n">`;

test('每份 README 页头都有 i18n 徽章', () => {
  assert.ok(readmes.length > 0, '必须至少有一份 README');
  for (const name of readmes) {
    const text = readFileSync(resolve(ROOT, name), 'utf8');
    assert.ok(
      text.includes(badge(readmes.length)),
      `${name} 必须带 i18n-${readmes.length} languages 徽章`,
    );
  }
});

test('i18n 徽章在页头徽章段落内', () => {
  for (const name of readmes) {
    const text = readFileSync(resolve(ROOT, name), 'utf8');
    const at = text.indexOf(badge(readmes.length));
    assert.ok(at !== -1, `${name} 先要有 i18n 徽章`);
    const open = text.lastIndexOf('<p align="center">', at);
    const close = text.indexOf('</p>', at);
    assert.ok(
      open !== -1 && close !== -1 && close > at,
      `${name} 的 i18n 徽章必须放在页头 <p align="center"> 段落内`,
    );
  }
});
