// 左侧栏底部选色入口 + 加号面板移除权限命令。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');

const drawer = read('app/src-tauri/android/native/DrawerView.kt');
const glyphs = read('app/src-tauri/android/native/Glyphs.kt');
const chat = read('app/src-tauri/android/native/NativeChatView.kt');

test('左侧栏底部有选色图标按钮，直接打开主题色弹窗', () => {
  assert.match(glyphs, /class Palette\s*\([^)]*\)\s*:\s*Path24\(/, '要有调色板图标');
  assert.match(drawer, /Glyphs\.Palette\(/, '底栏用调色板图标');
  assert.match(drawer, /ThemeColorDialog\(activity!!?, shell\)\.show\(\)/, '点击直接弹选色弹窗');
  assert.match(drawer, /"选择主题色"/, '有无障碍标签');
});

test('权限命令不在加号面板里，外部入口仍保留', () => {
  const start = chat.indexOf('private fun openAttachSheet(');
  const fn = chat.slice(start, chat.indexOf('private fun fetchAttachCatalogs(', start));
  assert.doesNotMatch(fn, /\/permission/, '加号面板不再列权限命令');
  assert.match(chat, /openPermissionSheet\(\)/, '权限入口仍由外部按钮提供');
});
