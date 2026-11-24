import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * job_output 回的是纯文本，不是 JSON。后台任务卡要把真正的输出显示出来，
 * 而不是只剩工具名与「N 在跑」计数。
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

test('job_output 纯文本按行解析，剥掉尾部状态元信息', () => {
  const parse = bodyOf(card, 'parseJobs');
  assert.match(parse, /lineSequence\(\)/, '纯文本要按行拆');
  assert.match(parse, /\[status:/, '尾部的 [status: ...] 不当输出内容');
  assert.match(parse, /joinToString\("\\n"\)/, '多行输出合成一块');
});

test('后台任务卡把输出单独成块，等宽且可显示多行', () => {
  const render = bodyOf(view, 'renderJobCard');
  assert.match(render, /Theme\.Face\.MONO/, '输出用等宽字体');
  assert.match(render, /maxLines = 8/, '输出最多 8 行，不是两行省略');
});
