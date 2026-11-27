// B4：同文本连发两条，第二条不能被文本兜底判成「已画过」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

function bodyOf(source, signature) {
  const at = source.indexOf(signature);
  assert.notEqual(at, -1, `找不到函数：${signature}`);
  const open = source.indexOf('{', at + signature.length);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error(`函数没有闭合：${signature}`);
}

test('id 非空时只按 id 认领，不按文本兜底', () => {
  const src = readNative('ChatSessionController.kt');
  const drawn = bodyOf(src, 'fun isDrawn(id: String, text: String): Boolean');
  assert.match(drawn, /id\.isNotEmpty\(\)/, '要区分有无 id');
  assert.match(
    drawn,
    /if \(id\.isNotEmpty\(\)\) return pendingLocal\.any \{ it\.id == id && it\.drawn \}/,
    'id 非空时只按 id 返回，绝不落到文本匹配',
  );
  assert.doesNotMatch(
    drawn,
    /if \(id\.isNotEmpty\(\)\) return[^\n]*it\.text/,
    'id 分支的返回不能落在文本匹配上（后面的 id 为空分支仍可退文本）',
  );
});

test('pendingFor 按 id 命中后才退文本', () => {
  const src = readNative('ChatSessionController.kt');
  const body = bodyOf(src, 'fun pendingFor(id: String, text: String): PendingLocal?');
  assert.doesNotMatch(
    body,
    /if \(id\.isNotEmpty\(\)\)[\s\S]{0,160}return pendingLocal\.firstOrNull \{ it\.text == text \}/,
    '文本兜底只在 id 为空时生效',
  );
});
