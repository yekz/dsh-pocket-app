import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * 工具卡状态文案中文化守卫。
 * 判据：用户 2026-11-24 反馈「更新任务树一会儿英文一会儿中文」。
 * 状态枚举必须由 ToolCallCard.statusLabel 唯一翻译，渲染层只取译文。
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const native = join(root, 'app', 'src-tauri', 'android', 'native');
const card = readFileSync(join(native, 'ToolCallCard.kt'), 'utf8');
const view = readFileSync(join(native, 'NativeChatView.kt'), 'utf8');

test('状态枚举有唯一翻译函数，done/complete/active/blocked/pending 都翻中文', () => {
  assert.match(card, /fun statusLabel\(status: String\): String/,
    'ToolCallCard 要有单一状态翻译入口');
  assert.match(card, /"done", "completed", "complete" -> "已完成"/, '完成态翻成已完成');
  assert.match(card, /"active", "in_progress", "working", "running" -> "进行中"/, '进行态翻成进行中');
  assert.match(card, /"blocked" -> "受阻"/, '受阻态翻成受阻');
  assert.match(card, /"pending" -> "待办"/, '待办态翻成待办');
});

test('任务行默认带中文状态文案，所有构造点自动取译文', () => {
  assert.match(card, /val statusText: String = statusLabel\(status\)/,
    'ToolCallRow 用默认值统一取译文，不必逐个构造点改');
});

test('目标摘要与小字的阶段也走翻译', () => {
  assert.match(card, /append\(statusLabel\(phase\)\)/, 'note 里的阶段翻中文');
  assert.match(card, /if \(phase\.isEmpty\(\)\) "目标" else statusLabel\(phase\)/,
    '卡片摘要里的阶段翻中文');
});

test('渲染层显示中文状态，不直接显示原始枚举', () => {
  assert.match(view, /text = task\.badgeText/, '行尾状态徽章显示译文');
});
