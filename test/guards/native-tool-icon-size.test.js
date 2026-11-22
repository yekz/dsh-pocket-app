// 工具行图标守卫：图标绘制尺寸与标签字号同高，不再比文字大一圈。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = new URL('../../', import.meta.url);
const view = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');

test('工具图标尺寸常量与标签字号一致', () => {
  assert.match(view, /TOOL_ICON_DP = 11f/, '图标绘制尺寸 11dp');
  assert.match(view, /Theme\.text\(activity, 11f, labelColor/, '标签字号 11sp');
  for (const g of ['Brain', 'EditBox', 'File', 'Code', 'Terminal', 'Tool']) {
    assert.match(view, new RegExp('Glyphs\\.' + g + '\\(activity, [^,]+, TOOL_ICON_DP\\)'), g + ' 图标要用 TOOL_ICON_DP');
  }
});
