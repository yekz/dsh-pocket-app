import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * 浮窗时间线：行尾百分比与分格条必须读同一份 done 读数。
 * 背景：done 元组在 LiveTimelineTask 解析时丢失，文字退回硬编码 50%，
 * 条子只画 16% 保底，同一条任务两处口径不同。
 */
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const native = join(root, 'app', 'src-tauri', 'android', 'native');
const card = readFileSync(join(native, 'ToolCallCard.kt'), 'utf8');
const panel = readFileSync(join(native, 'LivePanelView.kt'), 'utf8');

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

test('LiveTimelineTask 带 done 读数，不再把它丢掉', () => {
  assert.match(panel, /val doneX: Int = 0/, '任务行数据要带已完成步数');
  assert.match(panel, /val doneTotal: Int = 0/, '任务行数据要带总步数');
  const parse = bodyOf(panel, 'timelineTasksOf');
  assert.match(parse, /optJSONArray\("done"\)/, '解析任务时要读 done 元组');
});

test('浮窗行尾百分比按任务的 done 算，不再按状态猜', () => {
  const row = bodyOf(panel, 'timelineRow');
  assert.match(row, /rowPercentOf\(item\.status, item\.doneX, item\.doneTotal\)/,
    '百分比要收到 done 读数，与分格条同源');
});

test('没有 done 读数时文字不编造 50%', () => {
  const fn = bodyOf(card, 'rowPercentOf');
  assert.doesNotMatch(fn, /0\.5f/, '进行中状态不得硬编码半格');
  assert.match(fn, /"—"/, '没有真实进度时给未知标记');
});
