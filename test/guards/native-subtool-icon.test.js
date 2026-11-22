// 子工具图标守卫：子工具画正常图标，唯一区别是缩进。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = new URL('../../', import.meta.url);
const view = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');

test('工具行统一画图标，子工具不特殊关图标', () => {
  assert.match(view, /Glyphs\.Tool\(/, '普通工具画扳手');
  assert.doesNotMatch(view, /isSub/, 'isSub 特例已删除');
});

test('子工具只有缩进差异', () => {
  assert.doesNotMatch(view, /↳/, '无 ↳ 前缀');
  assert.match(view, /if \(indent\) rowView\.setPadding/, '子工具缩进');
});
