import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * 受阻不能和进行中共用陶土色。四处渲染都要读独立色槽：
 * 工具卡状态点、分格条、浮窗状态文字、浮窗状态点。
 */
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const native = join(root, 'app', 'src-tauri', 'android', 'native');
const theme = readFileSync(join(native, 'Theme.kt'), 'utf8');
const view = readFileSync(join(native, 'NativeChatView.kt'), 'utf8');
const bar = readFileSync(join(native, 'SegmentBar.kt'), 'utf8');
const panel = readFileSync(join(native, 'LivePanelView.kt'), 'utf8');

test('调色板有独立的受阻色槽', () => {
  assert.match(theme, /val blocked: Int/, 'Palette 要有 blocked 字段');
  assert.match(theme, /blocked = 0xFFE03131/, '浅色受阻用鲜红');
  assert.match(theme, /blocked = 0xFFFF6B6B/, '深色受阻用亮红');
});

test('工具卡状态点不再把受阻画成陶土色', () => {
  assert.doesNotMatch(view, /"blocked" -> palette\.clay/, '受阻不再用进行中色');
  assert.match(view, /"blocked" -> palette\.blocked/, '受阻用独立色');
});

test('分格条有受阻色，不再和进行中共色', () => {
  assert.match(bar, /var blockedColor = Color\.TRANSPARENT/, '分格条要有受阻色字段');
  assert.match(bar, /"blocked" -> blockedColor/, '受阻格用受阻色');
});

test('浮窗状态文字与状态点都用受阻色', () => {
  assert.match(panel, /p\.blocked/, '浮窗要读受阻色');
  assert.match(panel, /private fun statusSide\(/, '状态文字有独立渲染入口');
  assert.match(panel, /"blocked" -> p\.blocked/, '受阻文字用受阻色');
});
