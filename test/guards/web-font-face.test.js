// 网页侧字体统一：设计稿三套 woff2 打包进 app，@font-face 引入并作为字体栈首选。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const css = readFileSync(new URL('app/src/style.css', root), 'utf8');

test('三套 woff2 打包进 app/public/fonts', () => {
  for (const name of ['InterVariable.woff2', 'NotoSerifVariable.woff2', 'JetBrainsMonoVariable.woff2']) {
    assert.ok(existsSync(new URL('app/public/fonts/' + name, root)), '缺少字体 ' + name);
  }
});

test('style.css 定义 @font-face 并指向打包字体', () => {
  assert.match(css, /@font-face[\s\S]{0,200}InterVariable\.woff2/, 'Inter 字体声明');
  assert.match(css, /@font-face[\s\S]{0,200}NotoSerifVariable\.woff2/, 'Noto Serif 字体声明');
  assert.match(css, /@font-face[\s\S]{0,200}JetBrainsMonoVariable\.woff2/, 'JetBrains Mono 字体声明');
});

test('字体栈首选打包字体', () => {
  assert.match(css, /--serif:\s*"Claude Serif"/, '衬线首选打包字体');
  assert.match(css, /--sans:\s*"Claude Inter"/, '无衬线首选打包字体');
  assert.match(css, /--mono:\s*"Claude Mono"/, '等宽首选打包字体');
});
