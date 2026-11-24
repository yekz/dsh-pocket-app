// 列表标记守卫：每个列表项只能有一个 LeadingMarginSpan，既占槽又画标记。
// 之前 BulletDot + ListIndent 叠加，Android 把两个 margin 相加，文字缩进翻倍、圆点飘在左边。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const md = readFileSync(new URL('app/src-tauri/android/native/Markdown.kt', root), 'utf8');

function bodyOf(signature) {
  const start = md.indexOf(signature);
  assert.notEqual(start, -1, '找不到：' + signature);
  const paren = md.indexOf('(', start + signature.length - 1);
  let d = 0; let close = -1;
  for (let i = paren; i < md.length; i += 1) {
    if (md[i] === '(') d += 1;
    else if (md[i] === ')') { d -= 1; if (d === 0) { close = i; break; } }
  }
  const open = md.indexOf('{', close);
  let depth = 0;
  for (let i = open; i < md.length; i += 1) {
    if (md[i] === '{') depth += 1;
    else if (md[i] === '}') { depth -= 1; if (depth === 0) return md.slice(open, i + 1); }
  }
  throw new Error('没有闭合：' + signature);
}

const renderInto = bodyOf('fun renderInto(');
const render = bodyOf('fun render(');
const quote = bodyOf('private fun appendQuoteLines(');

test('有单一列表标记 span，占槽并画标记', () => {
  assert.match(md, /class ListMarkerSpan/, '要有统一标记 span');
  assert.match(md, /override fun getLeadingMargin\(first: Boolean\): Int = gutterPx/, '只占一个槽');
  assert.match(md, /canvas\.drawCircle/, '圆点由 span 画');
  assert.match(md, /canvas\.drawText\(label/, '有序数字与任务框由 span 画');
  assert.match(md, /if \(!first\) return/, '标记只画在首行，续行不重复');
});

test('旧的 BulletDot 与 ListIndent 已从列表分支移除', () => {
  assert.doesNotMatch(md, /class BulletDot/, '不许再叠加圆点 span');
  assert.doesNotMatch(md, /class ListIndent/, '不许再叠加缩进 span');
  for (const [name, body] of [['renderInto', renderInto], ['render', render], ['quote', quote]]) {
    assert.doesNotMatch(body, /ListIndent\(/, name + ' 不许挂第二个 margin span');
    assert.doesNotMatch(body, /BulletDot\(/, name + ' 不许单独画圆点');
  }
});

test('三条路径都用 ListMarkerSpan，且每项只有一个', () => {
  for (const [name, body] of [['renderInto', renderInto], ['render', render], ['quote', quote]]) {
    const count = (body.match(/setSpan\(ListMarkerSpan\(/g) ?? []).length;
    assert.ok(count >= 2, name + ' 无序/有序/任务都要用标记 span，实际 ' + count);
  }
});

test('有序数字与任务框不再作为文本前缀重复输出', () => {
  assert.doesNotMatch(renderInto, /out\.append\(o!!\.groupValues\[2\] \+ "\. "\)/,
    '有序数字由 span 画，不进正文');
  assert.doesNotMatch(render, /out\.append\(ordered!!\.groupValues\[2\] \+ "\. "\)/,
    'render 路径同理');
  assert.doesNotMatch(renderInto, /out\.append\(if \(checked\) "☑ " else "☐ "\)/,
    '任务框由 span 画');
  assert.doesNotMatch(render, /out\.append\(if \(checked\) "☑ " else "☐ "\)/,
    'render 路径任务框同理');
});

test('标记槽宽度按层级递增，续行与文字对齐', () => {
  assert.match(md, /LIST_INDENT_DP = 16f/, '每层递增 16dp');
  assert.match(md, /LIST_MARKER_BASE_DP = 20f/, '基础槽宽 20dp 容纳两位数与任务框');
  const counts = [renderInto, render, quote].map((b) => (b.match(/ListMarkerSpan\(/g) ?? []).length);
  assert.ok(counts.every((n) => n > 0), '三条路径都要传槽宽');
});
