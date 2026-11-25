// 内联面板挂载点守卫：挂载点必须是真正的 FrameLayout，不能是 ScrollView。
// ScrollView 继承 FrameLayout；抽屉加号在 PullScrollView 里，若停在那里，
// show() 连挂 scrim 与 sheet 两个子 View 就会抛 "ScrollView can host only one direct child"。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const panel = read('app/src-tauri/android/native/NativeInlinePanel.kt');
const drawer = read('app/src-tauri/android/native/DrawerView.kt');

test('挂载点搜索跳过 ScrollView，继续找真正的 FrameLayout', () => {
  assert.match(panel, /import android\.widget\.ScrollView/, '要能识别 ScrollView 类型');
  assert.match(
    panel,
    /while \(parent != null && \(parent !is FrameLayout \|\| parent is ScrollView\)\) parent = parent\.parent/,
    'ScrollView 虽是 FrameLayout 子类，但只能有一个子 View，不能当挂载点',
  );
});

test('抽屉根本身是 FrameLayout，跳过 ScrollView 后有合法落点', () => {
  assert.match(drawer, /class DrawerView\([^)]*\) : FrameLayout\(activity\)/, '抽屉根要能吃两个子 View');
});

test('不留诊断日志', () => {
  assert.doesNotMatch(panel, /inline show:/, '定位用的临时日志要清掉');
});
