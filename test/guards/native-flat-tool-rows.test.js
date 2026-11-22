// 工具行守卫：子工具唯一区别是缩进；无 ↳ 前缀、无竖线、不嵌套。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = new URL('../../', import.meta.url);
const view = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');

test('子工具用缩进区分，没有 ↳/竖线/嵌套', () => {
  assert.doesNotMatch(view, /↳/, '不得有 ↳ 前缀');
  assert.doesNotMatch(view, /子工具左侧竖线/, '不得有竖线');
  assert.doesNotMatch(view, /hasSub/, '不得嵌套进父 detail');
});

test('sub 块传 indent=true，普通工具 indent=false，用缩进区分', () => {
  const fn = view.slice(view.indexOf('private fun buildActivityRows('), view.indexOf('/** 工具行统一构建'));
  const sub = fn.slice(fn.indexOf('"sub" ->'), fn.indexOf('"context" ->'));
  assert.match(sub, /indent = true/, 'sub 块带缩进');
  assert.match(fn, /else -> addToolRow\([^)]*indent = false/, '普通工具不缩进');
  assert.match(view, /indent: Boolean = false/, 'addToolRow 有 indent 开关');
  assert.match(view, /if \(indent\) rowView\.setPadding\(Theme\.dp\(activity, DETAIL_INSET_DP\)/, '缩进用 DETAIL_INSET_DP');
});
