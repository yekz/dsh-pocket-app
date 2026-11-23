// 输入栏模式 chip 守卫：模式必须来自会话里的真实工具，不许写死 PTC。
// DSH 只有 native / ptc 两种工具呈现：native 直接暴露 bash/edit 等工具，
// ptc 只暴露 run_code。会话里出现哪种工具名，chip 就显示哪种模式。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const view = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');

test('模式 chip 不再写死 PTC', () => {
  assert.doesNotMatch(view, /val modeChip[\s\S]{0,200}?text\s*=\s*"PTC"/,
    'composer 里不许再用字面量 PTC 当模式');
  assert.match(view, /private lateinit var modeChip: TextView/, 'chip 要是字段，才能随会话更新');
});

test('工具名决定模式：run_code 是 PTC，直接工具是原生', () => {
  const start = view.indexOf('private fun noteToolMode(');
  assert.notEqual(start, -1, '要有统一的模式判定入口');
  const body = view.slice(start, start + 700);
  assert.match(body, /run_code/, 'PTC 的判据是 run_code 工具名');
  assert.match(body, /PTC/, 'PTC 模式文案');
  assert.match(body, /原生/, 'native 模式文案');
  assert.doesNotMatch(body, /text\s*=\s*"PTC"/, '仍不许在判定里写死固定文案');
});

test('实时与历史两条工具入口都喂给模式判定', () => {
  const addTool = view.slice(view.indexOf('private fun addToolRow('), view.indexOf('private fun addToolRow(') + 900);
  assert.match(addTool, /noteToolMode\(name\)/, '历史回放要按工具名更新模式');
  const result = view.slice(view.indexOf('private fun handleToolResult('), view.indexOf('private fun handleToolResult(') + 1100);
  assert.match(result, /noteToolMode\(/, '实时工具结果要按工具名更新模式');
});
