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

test('新会话标准模式也露出模式芯片，已开始的会话仍藏标准', () => {
  const start = view.indexOf('private fun syncModeChip(');
  assert.notEqual(start, -1, '要有统一的芯片显隐入口');
  const body = view.slice(start, start + 320);
  assert.match(body, /sessionCanChangeMode/, '显隐要区分空白会话与已开始的会话');
  assert.match(body, /modeChipLabel == "标准" && !sessionCanChangeMode/, '只有已开始会话才藏标准模式');
  assert.match(body, /modeChipLabel\.isEmpty\(\)/, '读不到模式时仍不显示假名字');
});

test('模式芯片标签存字段，轮次增减都重算显隐', () => {
  assert.match(view, /private var modeChipLabel: String = ""/, '标签要存成字段，轮次变化后才能重算');
  const render = view.slice(view.indexOf('private fun renderModeChip('), view.indexOf('private fun renderModeChip(') + 320);
  assert.match(render, /modeChipLabel = label/, '渲染时先存标签');
  assert.match(render, /syncModeChip\(\)/, '存完立刻重算显隐');
  const sync = view.slice(view.indexOf('private fun syncModeChip('), view.indexOf('private fun syncModeChip(') + 340);
  assert.match(sync, /modeChipLabel\.isEmpty\(\)/, '空标签不显示假名字');
  assert.match(sync, /modeChipLabel == "标准" && !sessionCanChangeMode/, '只有已开始会话才藏标准');

  // 会话从「新」变「已开始」的各处都要重算，否则标准模式会一直挂在输入栏。
  const addUser = view.indexOf('msgRoot.addView(wrap, index', view.indexOf('private fun addUser('));
  assert.match(view.slice(addUser, addUser + 420), /syncModeChip\(\)/, '用户气泡落地后要重算');
  const newTurn = view.indexOf('msgRoot.addView(turn.block', view.indexOf('private fun newTurn('));
  assert.match(view.slice(newTurn, newTurn + 260), /syncModeChip\(\)/, '助手轮次落地后要重算');

  const calls = (view.match(/syncModeChip\(\)/g) || []).length;
  assert.ok(calls >= 7, `重算调用点至少 7 处（渲染/换会话/历史/气泡/轮次），实际 ${calls}`);
});

test('模式浮窗对齐网页端：五项全称带描述、默认打勾、没有默认行', () => {
  const start = view.indexOf('private fun openModeSheet(');
  assert.notEqual(start, -1, '要有统一的模式浮窗入口');
  const body = view.slice(start, start + 1600);
  assert.doesNotMatch(body, /默认（宿主设置）/, '网页端面板只有五个模式，没有额外的默认行');
  assert.match(body, /NativeInlinePanel\.Row\(mode\.name/, '浮窗行用完整名称，如「标准模式」');
  assert.doesNotMatch(body, /shortName\(mode\.name\)/, '浮窗不再把名称去掉「模式」二字');
  assert.match(body, /sub = mode\.description/, '描述继续来自宿主清单兜底后的文案');
  assert.match(body, /snap\.current\.ifEmpty \{ snap\.defaultId \}/, '当前模式为空时勾选宿主默认项');
  assert.match(body, /applyMode\(sessionId, mode\.id, mode\.name\)/, '选中后把完整名称交给芯片更新');
  const apply = view.slice(view.indexOf('private fun applyMode('), view.indexOf('private fun applyMode(') + 700);
  assert.match(apply, /renderModeChip\(NativeModeMemory\.shortName\(label\)\)/, '芯片仍显示短名，标准模式继续隐藏');
});

test('工具入口不再改模式 chip', () => {
  assert.doesNotMatch(view, /noteToolMode\(/, '旧的按工具名判定要整段消失');
  const addTool = view.slice(view.indexOf('private fun addToolRow('), view.indexOf('private fun addToolRow(') + 900);
  assert.doesNotMatch(addTool, /modeChip/, '历史回放不碰模式 chip');
  const result = view.slice(view.indexOf('private fun handleToolResult('), view.indexOf('private fun handleToolResult(') + 1100);
  assert.doesNotMatch(result, /modeChip/, '实时工具结果不碰模式 chip');
});
