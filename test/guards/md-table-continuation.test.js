// MD 表格续行守卫：空行不截断表格块，遇到其它块才建表。
//
// 用户选方案 A：以竖线开头的行累积成一块，中间空行暂存，
// 遇到标题、代码围栏等块时才 buildTable。此守卫钉住解析主循环。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const MD = readFileSync(resolve(ROOT, 'app/src-tauri/android/native/Markdown.kt'), 'utf8');
const at = MD.indexOf('fun renderInto(');
const end = MD.indexOf('fun render(', at);
const RENDER_INTO = MD.slice(at, end);

test('renderInto 累积表格行而不是只认连续两行', () => {
  assert.ok(/val tableRows\s*=\s*ArrayList<List<String>>\(\)/.test(RENDER_INTO),
    'renderInto 必须有表格行累积器');
  assert.ok(!RENDER_INTO.includes('lines[i + 1].trimStart().startsWith("|")'),
    '不能再用连续两行判定表格起点');
});

test('空行暂存不收束，遇到其它块才建表', () => {
  assert.ok(/tableRows\.isNotEmpty\(\)[\s\S]{0,240}isBlank\(\)[\s\S]{0,80}continue/.test(RENDER_INTO),
    '空行必须暂存到当前表格块');
  assert.ok(/flushTable\(\)/.test(RENDER_INTO), '必须有建表收束函数');
  assert.ok((RENDER_INTO.match(/flushTable\(\)/g) || []).length >= 3,
    'flushTable 必须有定义、块收束和循环后收束三处');
});

test('表头分隔行过滤与表格 View 保持不变', () => {
  assert.ok(/raw\.matches\(Regex\(/.test(RENDER_INTO) && RENDER_INTO.includes('s:|-]'),
    '分隔行过滤必须保留');
  assert.ok(/buildTable\(context, palette, tableRows, onLink, onFullscreen/.test(RENDER_INTO),
    '仍用同一个 buildTable 渲染（可带 onLockSwipe 等可选参数）');
});
