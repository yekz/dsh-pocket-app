// L-11：快捷词点击只写搜索框一次回调。
// EditText.setText 已经触发 TextWatcher.onTextChanged → onQueryChanged，
// 点击里再显式 invoke 一次会让过滤跑两遍，异步补行时尤其明显。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const src = readNative('NativeInlinePanel.kt');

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

function braceBodyAt(source, marker) {
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, '找不到标记：' + marker);
  const open = source.indexOf('{', start + marker.length);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error('代码块没有闭合：' + marker);
}

test('快捷词点击不再二次触发 onQueryChanged', () => {
  const panel = bodyOf(src, 'private fun buildQuickSearches(');
  const click = braceBodyAt(panel, 'setOnClickListener');
  assert.ok(!click.includes('onQueryChanged'), 'setText 已触发 TextWatcher，点击里不能再调用 onQueryChanged');
  assert.match(click, /set(?:Query|Text)\(word\)/, '点击仍要把快捷词写进搜索框');
});
