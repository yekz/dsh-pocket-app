// 工具行三栏对齐守卫：图标、标签、预览、时长必须共用一条中线。
// Theme.text 默认带字体留白；只给标签关掉会把预览和时长顶高（MuMu 真机实测）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const chatView = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');

function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数：' + signature);
  const open = source.indexOf('{', start + signature.length);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error('函数没有闭合：' + signature);
}

test('addRow 的标签、预览、时长都关字体留白，和图标同一中线', () => {
  const body = bodyOf(chatView, 'private fun addRow(');
  const blocks = [
    ['标签', 'val labelView =', 'rowView.addView(labelView'],
    ['预览', 'val prev =', 'rowView.addView(prev'],
    ['时长', 'val dur =', 'rowView.addView(dur'],
  ];
  for (const [name, from, to] of blocks) {
    const start = body.indexOf(from);
    const block = body.slice(start, body.indexOf(to, start));
    assert.ok(block.includes('includeFontPadding = false'), name + ' 必须关字体留白，否则真机上与图标错位');
  }
});
