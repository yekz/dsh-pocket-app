// 命令面板守卫：输入 `/` 打开的内联面板必须有足够的可见高度，
// 且不显示附件三按钮与回到底部按钮。
//
// 命令面板复用加号面板：加号打开时保留图片/拍照/文件三按钮，
// 输入 `/` 触发的命令态只要命令列表。回到底部按钮悬浮在消息区，
// 面板展开时应隐藏，避免压在面板与遮罩之上。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const PANEL = readFileSync(resolve(ROOT, 'app/src-tauri/android/native/NativeInlinePanel.kt'), 'utf8');
const CHAT = readFileSync(resolve(ROOT, 'app/src-tauri/android/native/NativeChatView.kt'), 'utf8');

function body(src, marker, next) {
  const at = src.indexOf(marker);
  assert.ok(at !== -1, '缺少函数 ' + marker);
  const end = next ? src.indexOf(next, at) : -1;
  return src.slice(at, end > at ? end : at + 4000);
}

test('命令面板高度按可用空间比例兜底，不只是固定 96dp', () => {
  const b = body(PANEL, 'private fun layoutSheet()');
  const floor = b.match(/val floor\s*=\s*[^\n]+/);
  assert.ok(floor, 'layoutSheet 必须有面板最小高度 floor');
  assert.match(floor[0], /available/,
    '最小高度必须参考可用空间 available（按屏幕比例），当前写死：' + floor[0]);
});

test('命令触发的 add-on 面板不挂顶部三按钮', () => {
  const b = body(CHAT, 'private fun openAttachSheet(', 'private fun fetchAttachCatalogs');
  assert.match(b, /query\.isEmpty\(\)/,
    'openAttachSheet 必须按 query 是否为空区分加号与命令触发');
  assert.match(b, /val actions\s*=\s*if\s*\(query\.isEmpty\(\)\)\s*topActions\s*else\s*emptyList\(\)/,
    '命令态（query 非空）必须把 topActions 换成空列表');
  assert.match(b, /topActions\s*=\s*actions/,
    '面板配置必须传上面按命令态算出的 actions');
});

test('面板展开时回到底部按钮必须隐藏', () => {
  const calls = CHAT.match(/inlinePanel\.show\(/g) || [];
  assert.ok(calls.length > 0, '聊天页必须存在面板展开入口');
  // 每个 inlinePanel.show 之前都要先把回到底部按钮收起；
  // 用一个专门的显隐函数，保证四处面板（加号/命令/模型/权限）都覆盖。
  assert.match(CHAT, /private fun syncInlineChrome\(/,
    '需要有统一函数同步面板展开时的壳元素显隐');
  const b = body(CHAT, 'private fun syncInlineChrome(', 'private fun ');
  assert.match(b, /toBottomBtn\.visibility\s*=\s*View\.GONE/,
    '面板展开时 toBottomBtn 必须为 GONE');
});
