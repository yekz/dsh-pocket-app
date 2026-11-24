import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * 五类工具卡按各自数据分版式（2026-11-24 用户反馈）：
 * 只有任务树有完成百分比与时间行；子代理、目标、交付、后台任务按自己的字段画。
 * 任务树的百分比与时间样式不得泄漏到其它类别。
 */
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const native = join(root, 'app', 'src-tauri', 'android', 'native');
const card = readFileSync(join(native, 'ToolCallCard.kt'), 'utf8');
const view = readFileSync(join(native, 'NativeChatView.kt'), 'utf8');
const panel = readFileSync(join(native, 'LivePanelView.kt'), 'utf8');

function bodyOf(name) {
  const start = view.indexOf(`private fun ${name}(`);
  assert.ok(start > 0, `${name} 必须存在`);
  const next = view.indexOf('\n  private fun ', start + 1);
  return view.slice(start, next > 0 ? next : view.length);
}

test('卡片数据带类别，五个 parse 各自标记', () => {
  assert.match(card, /enum class ToolCardKind/, '要有类别枚举');
  assert.match(card, /val kind: ToolCardKind/, '卡片数据要带类别');
  for (const kind of ['TIMELINE', 'SUBAGENT', 'GOAL', 'DELIVER', 'JOB', 'TREE_CREATE']) {
    assert.match(card, new RegExp(`ToolCardKind\\.${kind}`), `${kind} 要有对应的构造标记`);
  }
});

test('渲染入口按类别分派到五个绘制函数', () => {
  const entry = bodyOf('renderToolCallCard');
  assert.match(entry, /when \(data\.kind\)/, '入口要按类别分派');
  for (const fn of ['renderTimelineCard', 'renderSubagentCard', 'renderGoalCard', 'renderDeliverCard', 'renderJobCard', 'renderTreeCreateCard']) {
    assert.match(view, new RegExp(`private fun ${fn}\\(`), `${fn} 要存在`);
  }
});

test('创建任务树卡只有标题，单独一种卡片形态', () => {
  const body = bodyOf('renderTreeCreateCard');
  assert.match(body, /palette\.clayWash/, '淡底要和别的工具卡区分');
  assert.match(body, /palette\.clay/, '左侧陶土短竖条作记忆点');
  assert.match(body, /data\.heading\.ifEmpty \{ label \}/, '卡里只有树标题');
  assert.match(body, /text = "任务树"/, '右侧小字说明这是树，不写空摘要');
  assert.doesNotMatch(body, /progressPercent\(/, '没有任务就不画完成率');
  assert.doesNotMatch(body, /formatTime\(/, '不画调用时刻');
  assert.doesNotMatch(body, /timelineToolTaskRow/, '不画空任务行');
  assert.match(card, /return parsed\.copy\(tasks = emptyList\(\), summary = "任务树", kind = ToolCardKind\.TREE_CREATE\)/,
    '创建树解析后要交给我自己的卡');
});

test('只有任务树卡画百分比与时间', () => {
  for (const fn of ['renderSubagentCard', 'renderGoalCard', 'renderDeliverCard', 'renderJobCard']) {
    const body = bodyOf(fn);
    assert.doesNotMatch(body, /progressPercent\(/, `${fn} 不画整体百分比`);
    assert.doesNotMatch(body, /rowPercent/, `${fn} 不画行百分比`);
    assert.doesNotMatch(body, /formatTime\(/, `${fn} 不画时间行`);
  }
  const entry = bodyOf('renderToolCallCard');
  assert.doesNotMatch(entry, /progressPercent\(/, '入口不直接画进度，交给任务树分支');
  assert.doesNotMatch(entry, /formatTime\(/, '入口不直接画时间，交给任务树分支');
});

test('任务树卡仍保留百分比与时间', () => {
  const body = bodyOf('renderTimelineCard');
  assert.match(body, /progressPercent\(data\.tasks\)/, '任务树卡头画整体完成率');
  assert.match(body, /formatTime\(row\.startedAt\)/, '任务树卡头画时间');
  const rowBody = bodyOf('timelineToolTaskRow');
  assert.match(rowBody, /rowPercent/, '任务树任务行画行进度');
});

test('任务树进度变化态：旧值来自 App 缓存，卡头与行都画旧 > 新', () => {
  assert.match(card, /class ToolProgressDelta/, '要有前后读数数据');
  assert.match(card, /val treeId: String/, '卡片数据要带树 id 作为缓存键');
  assert.match(card, /val progressDelta: ToolProgressDelta\?/, '卡片数据要能带变化态');
  assert.match(view, /treeProgressCache/, '要有按树 id 的进度缓存');
  assert.match(view, /attachProgressDelta\(timeline!!?\)/, '实时结果要算变化态');
  assert.doesNotMatch(view, /recordProgress/, '历史回放也写缓存，才能画出旧 > 新');
  const attach = bodyOf('attachProgressDelta');
  assert.match(attach, /ToolProgressDelta\(/, '算出前后读数');
  const timeline = bodyOf('renderTimelineCard');
  assert.match(timeline, /delta\.oldOverall/, '卡头画旧值');
  assert.match(timeline, /delta\.newOverall/, '卡头画新值');
  assert.match(timeline, /距离上次更新任务树/, '时间行写上次更新时刻');
  assert.match(timeline, /delta\?\.oldRows/, '任务行拿旧行值');
});

test('浮窗团队卡不画百分比，任务树行仍画', () => {
  const agent = panel.slice(panel.indexOf('private fun agentRow('), panel.indexOf('private fun formatWan('));
  assert.doesNotMatch(agent, /rowPercentOf\(/, '团队卡没有百分比概念');
  const timeline = panel.slice(panel.indexOf('private fun timelineRow('), panel.indexOf('private fun taskRow('));
  assert.match(timeline, /rowPercentOf\(item\.status, item\.doneX, item\.doneTotal\)/, '任务树行保留百分比');
});
