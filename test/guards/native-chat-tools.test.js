// 内置工具标题枚举 + 子调用嵌套渲染守卫。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';
const root = new URL('../../', import.meta.url);
const chat = nativeSource();

test('toolTitle 按宿主口径枚举内置工具为中文标题', () => {
  assert.match(chat, /private fun toolTitle\(name: String\): String/, '要有单一标题入口');
  const s = chat.indexOf('fun toolTitle(');
  const e = chat.indexOf('\n  }', s);
  const body = chat.slice(s, e);
  for (const name of [
    'get_goal', 'update_goal', 'todo_write', 'run_code', 'bash', 'read', 'grep',
    'timeline_pull', 'timeline_tasks', 'terminal_open', 'user_terminal_read',
    'ego_click', 'dshm_list', 'mcp__omd-state__state_write', 'advanced_search', 'preview_page',
  ]) {
    assert.ok(body.includes('"' + name + '"'), '标题表要覆盖 ' + name);
  }
  // worktree 系列（官方工具名是 enter_worktree / exit_worktree，不是 create_*）
  assert.ok(body.includes('"enter_worktree"'), '标题表要覆盖 enter_worktree');
  assert.ok(body.includes('"exit_worktree"'), '标题表要覆盖 exit_worktree');
  // 未收录工具也要有可读兜底，不再笼统显示「工具调用」
  assert.match(chat, /private fun humanizeToolName\(/, '要有未收录工具的兜底');
  assert.ok(body.includes('查看目标'), 'get_goal → 查看目标');
  assert.ok(body.includes('更新任务清单'), 'todo_write → 更新任务清单');
});

test('toolTitle 覆盖新版插件工具且键不重复', () => {
  const s = chat.indexOf('fun toolTitle(');
  const e = chat.indexOf('\n    else ->', s);
  const body = chat.slice(s, e);
  const names = [...body.matchAll(/^    "([^"]+)" ->/gm)].map((m) => m[1]);
  assert.ok(names.length >= 220, '标题表要覆盖当前 DSH 工具目录与插件工具');
  assert.equal(new Set(names).size, names.length, '标题表不能有重名键');
  for (const name of [
    'timeline_pull', 'timeline_read', 'timeline_reply', 'timeline_tasks', 'timeline_tree',
    'terminal_open', 'terminal_read', 'user_terminal_list', 'user_terminal_read',
  ]) {
    assert.ok(names.includes(name), '标题表要覆盖 ' + name);
  }
});

test('onFrame 分派子调用 ptc-dispatch 事件', () => {
  assert.ok(chat.includes('"tool/ptc-dispatch-start"'), '要处理子调用开始');
  assert.ok(chat.includes('"tool/ptc-dispatch"'), '要处理子调用结果');
  assert.ok(chat.includes('subId, indent = true'), '子行进同一键空间，只多缩进');
});

test('折叠行标签用工具标题，不是笼统的「工具」', () => {
  assert.ok(/addRow\([^)]*toolTitle\(/.test(chat), '工具行创建时传工具标题');
});

test('工具行预览用参数里的路径，不用裸工具名 read / edit', () => {
  assert.match(chat, /addRow\(turn, kindFromToolName\(name\), toolPreview\(name, args\)/,
    '建行时就用 toolPreview 算预览');
  // 另一个建行点在 ensureTool / handleToolResult 里，也不许把裸工具名塞进预览位。
  assert.doesNotMatch(
    chat.slice(chat.indexOf('private fun ensureTool('), chat.indexOf('private fun renderToolInput(')),
    /addRow\(turn, kindFromToolName\(name\), name\.ifEmpty/,
    '不许把工具名塞进预览位');
});
