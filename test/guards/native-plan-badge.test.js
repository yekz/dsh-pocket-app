// 顶栏计划徽标的四段接线守卫（先红）。
// 状态源是宿主 plan 投影的 active，走现有会话快照下发；不新增端点，也不另起轮询。
// 缺任何一段，真机表现为「手机进了计划模式但顶栏没图标」或「图标停在旧会话」。
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (p) => readFileSync(`${root}/${p}`, 'utf8');
const sessions = read('lib/sessions.mjs');
const models = read('app/src-tauri/android/native/Models.kt');
const shell = read('app/src-tauri/android/native/NativeShell.kt');
const topBar = read('app/src-tauri/android/native/TopBarView.kt');

test('会话行把 plan 投影的 active 透成 planActive', () => {
  assert.match(sessions, /planActive:\s*summary\?\.projections\?\.values\?\.plan\?\.active\s*===\s*true/,
    'planActive 必须只读 active；pending 未提交时不能亮图标');
});

test('SessionRow 声明并解析 planActive', () => {
  assert.match(models, /val planActive:\s*Boolean\s*=\s*false/, '会话行要有带默认值的字段');
  assert.match(models, /planActive\s*=\s*Json\.bool\(o,\s*"planActive"\)/, 'JSON 解析要读同一字段名');
});

test('renderTopBar 按当前会话行的 planActive 刷顶栏', () => {
  assert.match(shell, /setPlanMode\(/, 'renderTopBar 要把状态交给顶栏');
  assert.match(shell, /sessionRow\(/, '状态必须取当前会话行，不能取列表第一条');
});

test('顶栏有主题色 plan 徽标，setPlanMode 只切可见性', () => {
  assert.match(topBar, /setPlanMode\(active:\s*Boolean\)/, '要有即时刷新的入口');
  assert.match(topBar, /View\.VISIBLE/, '激活时显示');
  assert.match(topBar, /View\.GONE/, '退出时隐藏');
  assert.match(topBar, /p\.clay/, '徽标用主题色，不用语义色');
  assert.match(topBar, /"plan"/, '徽标写 plan 字样');
});
