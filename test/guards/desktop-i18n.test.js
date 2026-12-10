// 桌面端 i18n 接入守卫：用户可见中文不得硬编码，必须走 t()/data-i18n/dk()。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => readFileSync(resolve(root, p), 'utf8');

test('index.html 用户可见中文节点带 data-i18n', () => {
  const html = read('app/index.html');
  const tagged = [...html.matchAll(/data-i18n="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(tagged.length >= 30, `data-i18n 数量应 >= 30，实际 ${tagged.length}`);
  for (const key of ['还没有打开的会话', '设置', '主题色', '添加电脑', '检查更新', '工作区']) {
    assert.ok(tagged.includes(key), `缺少 data-i18n="${key}"`);
  }
  assert.match(html, /id="languageBtn"/, '设置页缺语言行按钮');
  assert.match(html, /id="languageValue"/, '设置页缺语言行当前值');
  assert.match(html, /id="languageDlg"/, '缺语言选择弹窗');
});

test('small desktop modules route visible Chinese through t()', () => {
  for (const file of ['app/src/line-cells.js', 'app/src/probe-fallback.js']) {
    const src = read(file);
    assert.match(src, /import\s*\{[^}]*\bt\b[^}]*\}\s*from\s*['"]\.\/i18n\/generated\.js['"]/,
      `${file} 未 import t()`);
  }
  assert.match(read('app/src/line-cells.js'), /t\(['"]通['"]\)/, 'line-cells 的「通」未走 t()');
  assert.match(read('app/src/line-cells.js'), /t\(['"]不通['"]\)/, 'line-cells 的「不通」未走 t()');
  assert.match(read('app/src/probe-fallback.js'), /t\(['"]WebView 可达['"]\)/, 'probe 的提示未走 t()');
});

test('main.js exposes translation bridge, language picker and i18n runtime', () => {
  const src = read('app/src/main.js');
  assert.match(src, /window\.__pocketT\s*=\s*t/, 'main.js 未暴露 window.__pocketT');
  assert.match(src, /languageBtn/, 'main.js 未接语言行按钮');
  assert.match(src, /LANG_LABELS/, 'main.js 未用 LANG_LABELS 列语言');
  const runtime = read('app/src/i18n/runtime.js');
  assert.match(runtime, /data-i18n/, 'runtime.js 未做 data-i18n 重绘');
  assert.match(runtime, /pocket\.language/, 'runtime.js 缺 localStorage 持久化 key');
});

test('drawer.js uses global translation bridge with fallback', () => {
  const src = read('app/src/drawer/drawer.js');
  assert.match(src, /window\.__pocketT/, 'drawer.js 未用 window.__pocketT');
  assert.match(src, /key/, 'drawer.js 缺 key 兜底');
});

test('update.js routes visible Chinese through t()', () => {
  const src = read('app/src/update.js');
  assert.match(src, /import\s*\{[^}]*\bt\b[^}]*\}\s*from\s*['"]\.\/i18n\/generated\.js['"]/,
    'update.js 未 import t()');
  assert.ok(!src.includes('note(`有新版本'), '更新提示未走 t()');
});