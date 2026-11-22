// 原生聊天页「思考默认展开、结束后自动收起留首句」守卫。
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

test('ensureThought 创建思考行后默认展开明细', () => {
  const body = bodyOf(chatView, 'private fun ensureThought(');
  assert.match(body, /detail\.visibility = View\.VISIBLE/, '思考行创建后默认展开，让用户看到逐字思考');
});

test('finishRow 仍负责完成后收起', () => {
  const body = bodyOf(chatView, 'private fun finishRow(');
  assert.match(body, /detail\.visibility = View\.GONE/, '收束时明细收起');
});

test('foldThought 收起后留首句摘要', () => {
  const body = bodyOf(chatView, 'private fun foldThought(');
  assert.match(body, /firstSentence\(/, '收起时取首句做预览');
  const fs = bodyOf(chatView, 'private fun firstSentence(');
  assert.match(fs, /oneLine\(first\)/, '首句压成单行，按可用宽度 ellipsize');
});
