import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * 创建任务树卡：用统一卡壳画树名 + 树 id + 已创建，不套扁条提示样式。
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

test('创建树有独立类别', () => {
  assert.match(card, /TREE_CREATE/, '创建树单独一类');
  assert.match(view, /ToolCardKind\.TREE_CREATE -> renderTreeCreateCard/, '分派到专用卡');
});

test('创建树卡用统一卡壳，画树名 + 树 id + 已创建', () => {
  const body = bodyOf(view, 'renderTreeCreateCard');
  assert.match(body, /toolCardShell\(/, '用统一卡壳');
  assert.match(body, /data\.treeId/, '画树 id');
  assert.match(body, /已创建/, '画已创建状态');
  assert.doesNotMatch(body, /clayWash/, '不再是扁条提示样式');
});
