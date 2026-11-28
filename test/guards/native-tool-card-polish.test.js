import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * 真机截图评审后的细节守卫（2026-11-25）：
 * 空任务卡要有空态、未知旧值不能画成变化、失败调用要出中文错误摘要，
 * 目标 id 与百分比的显示精度按可读性收敛。
 */
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const native = join(root, 'app', 'src-tauri', 'android', 'native');
const card = readFileSync(join(native, 'ToolCallCard.kt'), 'utf8');
const view = readFileSync(join(native, 'NativeChatView.kt'), 'utf8');

function bodyOf(source, name) {
  const start = source.search(new RegExp(`(?:^|\\n)\\s*(?:private|internal) fun ${name}\\(`));
  assert.ok(start > 0, `${name} 必须存在`);
  let depth = 0;
  let seenOpen = false;
  for (let i = start; i < source.length; i += 1) {
    if (source[i] === '{') { depth += 1; seenOpen = true; }
    if (source[i] === '}') {
      depth -= 1;
      if (seenOpen && depth === 0) return source.slice(start, i + 1);
    }
  }
  assert.fail(`${name} 没有闭合`);
}

test('任务树卡没有任务时画空态，并且不画时间行', () => {
  const body = bodyOf(view, 'renderTimelineCard');
  assert.match(body, /data\.tasks\.isEmpty\(\)/, '要先判空');
  assert.match(body, /toolEmptyRow\("没有任务"\)/, '空任务要给一句说明');
  assert.ok(body.indexOf('toolEmptyRow("没有任务")') < body.indexOf('formatTime(row.startedAt)'),
    '空态要在时间行之前返回');
});

test('行百分比旧值为未知时不画变化箭头', () => {
  const body = bodyOf(view, 'timelineToolTaskRow');
  assert.match(body, /oldPercent\?\.takeIf/, '旧值要先过滤未知读数');
  assert.match(body, /it != "—"/, '未知标记不得进入变化态');
});

test('工具卡失败时画中文错误摘要', () => {
  const apply = bodyOf(view, 'applyToolResult');
  assert.match(apply, /toolErrorRow\(error\)/, '卡片分支要把错误画出来');
  const row = bodyOf(view, 'toolErrorRow');
  assert.match(row, /toolErrorText\(error\)/, '错误摘要走统一翻译源');
  assert.match(card, /internal fun toolErrorText\(/, '错误翻译是纯函数');
});

test('目标卡 id 只显示前 8 位', () => {
  const body = bodyOf(card, 'parseGoal');
  assert.match(body, /take\(8\)/, '长 id 要缩略');
  assert.match(body, /"…"/, '缩略后加省略号');
});

test('行与兜底百分比按整数与一位小数输出', () => {
  assert.match(card, /internal fun percentText\(/, '要有统一格式函数');
  assert.ok(!bodyOf(card, 'percentText').includes('"%.2f%%"'), '行与兜底格式不得固定两位小数');
  assert.match(bodyOf(card, 'rowPercentOf'), /percentText\(/, '行进度走统一格式');
  assert.match(bodyOf(card, 'progressPercent'), /percentText\(/, '兜底整体进度走统一格式');
  assert.match(bodyOf(card, 'formatOverallProgress'), /"%.2f%%"/, '卡头全树进度与网页端同为两位小数');
});
