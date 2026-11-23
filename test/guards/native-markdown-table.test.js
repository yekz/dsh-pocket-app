// 原生 Markdown 表格守卫：表头不用主题色，表格上下留独立间距。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = new URL('../../', import.meta.url);
const md = readFileSync(new URL('app/src-tauri/android/native/Markdown.kt', root), 'utf8');

function bodyOf(signature) {
  const start = md.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数：' + signature);
  // 参数表里可能有 `= {}` 默认值，先跳过参数表再取函数体。
  const parenOpen = md.indexOf('(', start + signature.length - 1);
  let parenDepth = 0;
  let parenClose = -1;
  for (let i = parenOpen; i < md.length; i += 1) {
    if (md[i] === '(') parenDepth += 1;
    else if (md[i] === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) { parenClose = i; break; }
    }
  }
  assert.notEqual(parenClose, -1, '参数表没有闭合：' + signature);
  const open = md.indexOf('{', parenClose);
  let depth = 0;
  for (let i = open; i < md.length; i += 1) {
    if (md[i] === '{') depth += 1;
    else if (md[i] === '}') {
      depth -= 1;
      if (depth === 0) return md.slice(open, i + 1);
    }
  }
  throw new Error('函数没有闭合：' + signature);
}

test('表头用正文色，不再用主题色', () => {
  const body = bodyOf('private fun buildTable(');
  assert.match(body, /r == 0\) palette\.ink\b/, '表头用正文主色');
  assert.doesNotMatch(body, /r == 0\) palette\.clayText/, '表头不得再用主题色');
  assert.match(body, /if \(r == 0\) setTypeface\(null, Typeface\.BOLD\)/, '表头保留加粗区分');
});

test('表格单元格里的行内 markdown 会被渲染', () => {
  const body = bodyOf('private fun buildTable(');
  assert.match(body, /inline\(context, palette, cellBody, cellText, onLink\)/, '单元格文本要走 inline 解析');
  assert.match(body, /text = cellBody/, '解析结果写回单元格');
});

test('列宽按内容自适应，不再均分整行', () => {
  const body = bodyOf('private fun buildTable(');
  assert.match(body, /isStretchAllColumns = false/, '禁止所有列强行拉成等宽');
  assert.match(body, /TableRow\.LayoutParams\.WRAP_CONTENT, TableRow\.LayoutParams\.WRAP_CONTENT/,
    '前面的列按内容宽度');
  assert.match(body, /c == cols - 1/, '最后一列吃掉剩余宽度');
  assert.match(body, /maxWidth = dp\(context, 120f\)/, '自适应列要有上限，长单元格不能挤爆屏幕');
});

test('表格上下留出独立间距，不跟普通段落共用 4dp', () => {
  assert.match(md, /TABLE_GAP_DP = 12f/, '表格间距要有具名常量');
  const body = bodyOf('fun renderInto(');
  assert.match(body, /topMargin = TABLE_GAP_DP|topMargin = dp\(context, TABLE_GAP_DP\)/, '表格上边距用专用间距');
  assert.match(body, /bottomMargin = TABLE_GAP_DP|bottomMargin = dp\(context, TABLE_GAP_DP\)/, '表格下边距用专用间距');
});
