// 输入栏模式 chip 守卫：模式名只从宿主来，不许按工具名猜 PTC / 原生。
// 工具名只说明工具呈现方式，不是 DSH 的模式；旧实现把 run_code 当 PTC、bash 当原生，
// 与宿主「标准模式」对不上，正是这次要修的病根。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const view = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');

test('模式 chip 仅新会话可点，文案不写死', () => {
  assert.match(view, /private lateinit var modeChip: TextView/, 'chip 要是字段，才能随会话更新');
  assert.match(view, /setOnClickListener \{ if \(sessionCanChangeMode\) openModeSheet\(\) \}/, '只有新会话点芯片才打开模式浮窗');
  assert.doesNotMatch(view, /modeChip\.text = "PTC"/, '不许写死 PTC');
  assert.doesNotMatch(view, /modeChip\.text = "原生"/, '不许写死原生');
});

test('chip 从宿主模式清单取名，并去掉「模式」二字', () => {
  const start = view.indexOf('private fun loadCurrentMode(');
  assert.notEqual(start, -1, '要有统一的模式读取入口');
  const body = view.slice(start, start + 900);
  assert.match(body, /NativeModeMemory\.syncOnce\(/, '走模式缓存与懒同步');
  assert.match(body, /NativeModeMemory\.shortName\(/, '显示名去后缀');
  assert.match(body, /snap\.current/, '取这条会话自己的 preset');
  assert.doesNotMatch(body, /run_code|ptc-dispatch/, '不许从工具名推断');
});

test('工具入口不再改模式 chip', () => {
  assert.doesNotMatch(view, /noteToolMode\(/, '旧的按工具名判定要整段消失');
  const addTool = view.slice(view.indexOf('private fun addToolRow('), view.indexOf('private fun addToolRow(') + 900);
  assert.doesNotMatch(addTool, /modeChip/, '历史回放不碰模式 chip');
  const result = view.slice(view.indexOf('private fun handleToolResult('), view.indexOf('private fun handleToolResult(') + 1100);
  assert.doesNotMatch(result, /modeChip/, '实时工具结果不碰模式 chip');
});
