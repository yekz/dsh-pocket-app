// 新建会话模式交互守卫：点加号直接建会话，模式在聊天页像权限一样选。
// 中文名由 App 侧兜底，因为宿主常把内置 preset 的 id 原样当 name 回传。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const drawer = read('app/src-tauri/android/native/DrawerView.kt');
const chat = read('app/src-tauri/android/native/NativeChatView.kt');
const memory = read('app/src-tauri/android/native/NativeModeMemory.kt');
const caps = read('lib/native/capabilities.mjs');

test('抽屉加号直接建会话，不再弹模式预选浮窗', () => {
  assert.match(drawer, /plus\.setOnClickListener \{ shell\.newSession\(server\.id, ws\.id\) \}/,
    '点加号就建会话，模式留给聊天页再选');
  assert.doesNotMatch(drawer, /openNewSessionSheet/, '抽屉里不要保留预选浮窗');
  assert.doesNotMatch(drawer, /modePanel/, '抽屉里不要保留模式浮窗状态');
});

test('聊天页模式芯片可点，浮窗样式仿权限面板', () => {
  const chip = chat.slice(chat.indexOf('modeChip = Theme.text('), chat.indexOf('modeChip = Theme.text(') + 800);
  assert.match(chip, /setOnClickListener/, '模式芯片要能点开浮窗');
  assert.match(chat, /private fun openModeSheet\(/, '要有统一的模式浮窗入口');
  const sheet = chat.slice(chat.indexOf('private fun openModeSheet('), chat.indexOf('private fun openModeSheet(') + 1400);
  assert.match(sheet, /NativeInlinePanel/, '复用与权限面板相同的内联面板');
  assert.match(sheet, /modes\.select/, '选中后调能力端点改当前会话模式');
  assert.match(sheet, /NativeInlinePanel\.Row\(mode\.name/, '浮窗行显示网页端同款完整名称');
});

test('内置模式中文名在 App 侧兜底，端点不重复翻译', () => {
  assert.match(memory, /"standard"\s+to\s+"标准模式"/, 'standard 要有中文名');
  assert.match(memory, /"ptc"\s+to\s+"PTC 模式"/);
  assert.match(memory, /"minimal"\s+to\s+"极简模式"/);
  assert.match(memory, /"cordis"\s+to\s+"创造模式"/);
  assert.match(memory, /hostName\.isNotEmpty\(\) && hostName != id/, '宿主把 id 当名字时要用中文兜底');
  assert.doesNotMatch(caps, /BUILT_IN_MODE_NAMES/, '中文名只有一个家，不放在端点层');
});

test('模式清单与当前会话模式仍从宿主读', () => {
  assert.match(caps, /'modes\.list'/, '清单端点保留');
  assert.match(caps, /'modes\.select'/, '改模式端点保留');
  assert.match(chat, /NativeModeMemory\.syncOnce\(/, '芯片仍走宿主懒同步');
  assert.match(chat, /snap\.current/, '芯片显示当前会话自己的模式');
});
