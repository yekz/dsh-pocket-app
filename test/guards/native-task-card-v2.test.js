import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * 新版任务进展卡守卫（2026-11-24）。
 * 依据用户给的 DSH Web「更新任务进展」卡三张截图：
 * 卡头 = 标题 + 大号百分比 + 时间行；任务行 = 状态图标 + 标题 + 徽章 + 说明 + 行百分比。
 */
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const native = join(root, 'app', 'src-tauri', 'android', 'native');
const card = readFileSync(join(native, 'ToolCallCard.kt'), 'utf8');
const view = readFileSync(join(native, 'NativeChatView.kt'), 'utf8');

test('任务行带状态徽章与行百分比', () => {
  assert.match(card, /val badgeText: String/, '任务行要有状态徽章文案');
  assert.match(card, /val rowPercent: String/, '任务行要有百分比文案');
});

test('整体进度按完成任务数算，纯函数', () => {
  assert.match(card, /fun progressPercent\(tasks: List<ToolCallRow>\): String/,
    '要有整体进度计算函数');
  assert.match(card, /tasks\.count \{ it\.status == "done" \|\| it\.status == "completed" \}/,
    '完成数从 done/completed 数');
});

test('浮窗任务行右侧显示状态文案与百分比', () => {
  const panel = readFileSync(join(native, 'LivePanelView.kt'), 'utf8');
  assert.match(panel, /private fun timelineRow\(item: LiveTimelineTask\): View/, '浮窗时间线行是入口');
  assert.match(panel, /statusLabel\(item\.status\)/, '浮窗状态文案走同一翻译源');
  assert.match(panel, /rowPercentOf\(item\.status, item\.doneX, item\.doneTotal\)/,
    '浮窗百分比按 done 算，与工具卡和分格条同口径');
});

test('渲染层画标题 + 大号百分比 + 时间行', () => {
  assert.match(view, /private fun renderToolCallCard\(/, '保留专用卡片绘制入口');
  assert.match(view, /progressPercent\(data\.tasks\)/, '卡头要有大号百分比视图');
  assert.match(view, /formatTime\(row\.startedAt\)/, '卡头要有时间行');
});

test('任务行画状态徽章与行百分比', () => {
  assert.match(view, /badgeText/, '任务行要显示状态徽章');
  assert.match(view, /rowPercent/, '任务行要显示百分比');
});
