// 历史工具行懒加载守卫：折叠组展开时只建轻量行，输入/输出/diff 卡在点开该行时才构建。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');
const view = read('app/src-tauri/android/native/NativeChatView.kt');
const model = read('app/src-tauri/android/native/ChatTurnModel.kt');

function bodyOf(src, signature) {
  const start = src.indexOf(signature);
  assert.notEqual(start, -1, '找不到：' + signature);
  const open = src.indexOf('{', start + signature.length);
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  throw new Error('没有闭合：' + signature);
}

test('Row 带延迟构建闭包与已构建标记', () => {
  assert.match(model, /var lazyDetail: \(\(\) -> Unit\)\? = null/, 'Row 要能挂延迟构建闭包');
  assert.match(model, /var detailBuilt: Boolean = false/, 'Row 要标记详情是否已构建');
});

test('applyToolResult 支持 lazyDetail', () => {
  const sig = 'private fun applyToolResult(';
  const start = view.indexOf(sig);
  assert.notEqual(start, -1);
  const head = view.slice(start, view.indexOf('{', start));
  assert.match(head, /lazyDetail: Boolean = false/, '结果渲染要有 lazy 开关，默认即时');
});

test('lazy 时只算预览和 diff 统计，不建卡片', () => {
  const body = bodyOf(view, 'private fun applyToolResult(');
  assert.match(body, /if \(!hasDiff && !hasRead && args\.isNotEmpty\(\)\)/, '预览仍要立即算');
  assert.match(body, /if \(hasDiff\) setDiff\(row\.diffStat, diff\)/, '+N -N 写入独立计数列，仍要立即算');
  assert.match(body, /if \(!lazyDetail \|\| row\.detailBuilt\)/, '已构建或实时路径要立即构建');
  assert.match(body, /row\.lazyDetail = build/, '延迟构建要挂到 row 上');
  assert.match(body, /row\.detail\.visibility == View\.VISIBLE/, '已是展开态要立即构建');
});

test('历史工具行传 lazyDetail=true，实时路径保持即时', () => {
  const addToolRow = bodyOf(view, 'private fun addToolRow(');
  assert.match(addToolRow, /applyToolResult\(row, name, args, output, diff, error, label, lazyDetail = true/,
    '历史工具行延迟构建');
  assert.doesNotMatch(addToolRow, /recordProgress/, '历史回放也走进度缓存，才能画出旧 > 新');
  const calls = view.match(/applyToolResult\([^)]*\)/g) || [];
  const live = calls.filter((c) => c.includes('toolTitle(toolName)'));
  assert.equal(live.length, 1, '实时结果渲染存在');
  assert.doesNotMatch(live[0], /lazyDetail/, '实时路径不能延迟，否则流式结果看不到');
});

test('点开工具行时先构建详情再显示', () => {
  const body = bodyOf(view, 'private fun addRow(');
  assert.match(body, /if \(opening && row\.lazyDetail != null\)/, '只在展开时构建');
  assert.match(body, /row\.lazyDetail\?\.invoke\(\)/, '调用延迟闭包');
  assert.match(body, /row\.detailBuilt = true/, '构建后标记，避免重复');
  assert.match(body, /row\.lazyDetail = null/, '构建后清空闭包');
});
