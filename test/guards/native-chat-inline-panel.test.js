// 内联面板守卫：通用组件必须锚在输入框上方，且不铺全屏黑遮罩。
// 该文件由 NativeChatView.kt 后续接线，守卫只锁组件自身的契约，不碰接线。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const file = new URL('app/src-tauri/android/native/NativeInlinePanel.kt', root);

test('组件文件存在', () => {
  assert.ok(existsSync(file), 'app/src-tauri/android/native/NativeInlinePanel.kt 必须存在');
});

const src = existsSync(file) ? readFileSync(file, 'utf8') : '';

test('导出 class NativeInlinePanel 与必需方法', () => {
  assert.ok(/class NativeInlinePanel\s*\(/.test(src), '必须有 class NativeInlinePanel');
  assert.ok(/fun isOpen\(\)\s*:\s*Boolean/.test(src), '必须有 fun isOpen(): Boolean');
  assert.ok(/fun dismiss\(\s*\)/.test(src), '必须有 fun dismiss()');
  assert.ok(/fun show\(anchor:\s*View,/.test(src), '必须有 show(anchor: View, ...)');
});

test('导出 PanelConfig / Group / Row 数据类', () => {
  assert.ok(/data class PanelConfig\s*\(/.test(src), '必须有 data class PanelConfig');
  assert.ok(/val title:\s*String/.test(src), 'PanelConfig 必须有 title');
  assert.ok(/val searchHint:\s*String\?\s*=\s*null/.test(src), 'PanelConfig 必须有 searchHint 默认值 null');
  assert.ok(/data class Group\s*\(/.test(src), '必须有 data class Group');
  assert.ok(/data class Row\s*\(/.test(src), '必须有 data class Row');
  assert.ok(/val picked:\s*Boolean\s*=\s*false/.test(src), 'Row 必须有 picked 默认值 false');
  assert.ok(/val onClick:\s*\(\)\s*->\s*Unit/.test(src), 'Row 必须有 onClick 回调');
});

test('面板锚在输入框上方，不用全屏黑遮罩', () => {
  assert.ok(src.includes('getLocationOnScreen'), '必须用 getLocationOnScreen 取 anchor 屏幕坐标');
  assert.ok(/while \(parent != null && \(parent !is FrameLayout \|\| parent is ScrollView\)\) parent = parent\.parent/.test(src), '挂载点要跳过 ScrollView，找能容两个子 View 的 FrameLayout');
  assert.ok(/gravity\s*=\s*Gravity\.TOP|Gravity\.TOP/.test(src), '布局必须 gravity=TOP');
  assert.ok(/topMargin/.test(src), '必须用 topMargin 把面板顶到 anchor 上方');
  assert.ok(!src.includes('0x99000000'), '禁止全屏黑色遮罩 0x99000000');
});

test('有 EditText 搜索框并回调 onQueryChanged', () => {
  assert.ok(src.includes('EditText'), '必须有 EditText 搜索框');
  assert.ok(/addTextChangedListener|TextWatcher/.test(src), '搜索框必须监听文本变化');
  assert.ok(src.includes('onQueryChanged'), '文本变化必须回调 onQueryChanged');
});

test('picked 行用 palette.hover 高亮并显示勾选', () => {
  assert.ok(/row\.picked|picked\s*->/.test(src), '必须读取 Row.picked');
  assert.ok(/if \(row\.picked\) palette\.hover else Color\.TRANSPARENT/.test(src), 'picked 行背景必须用 palette.hover');
  assert.match(src, /if \(row\.picked\) \{\s*addView\(Glyphs\.Path24\(/, 'picked 行必须画勾选标记');
  assert.ok(src.includes('palette.clayText'), 'picked 行文字必须用 palette.clayText');
});
