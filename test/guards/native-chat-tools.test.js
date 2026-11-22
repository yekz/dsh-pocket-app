// 内置工具标题枚举 + 子调用嵌套渲染守卫。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = new URL('../../', import.meta.url);
const chat = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');

test('toolTitle 按宿主口径枚举内置工具为中文标题', () => {
  assert.match(chat, /private fun toolTitle\(name: String\): String/, '要有单一标题入口');
  const s = chat.indexOf('private fun toolTitle(');
  const e = chat.indexOf('\n  }', s);
  const body = chat.slice(s, e);
  for (const name of ['get_goal', 'update_goal', 'todo_write', 'run_code', 'bash', 'read', 'grep']) {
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

test('onFrame 分派子调用 ptc-dispatch 事件', () => {
  assert.ok(chat.includes('"tool/ptc-dispatch-start"'), '要处理子调用开始');
  assert.ok(chat.includes('"tool/ptc-dispatch"'), '要处理子调用结果');
  assert.ok(chat.includes('subRows'), '要按 subCallId 追踪子行');
});

test('折叠行标签用工具标题，不是笼统的「工具」', () => {
  assert.ok(/addRow\([^)]*toolTitle\(/.test(chat), '工具行创建时传工具标题');
});
