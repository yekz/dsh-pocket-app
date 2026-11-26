// L-14：能力端点响应按 UTF-8 一次解码。
// 8192 字节一块各自 String(chunk,...) 会把跨块的中文截成 U+FFFD，
// 模型列表 / 提问卡的描述就会出现乱码方块。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const src = readNative('NativeCapabilities.kt');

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

test('readCapped 累积字节后一次解码', () => {
  const body = bodyOf(src, 'private fun readCapped(');
  assert.ok(!/String\(chunk,\s*0,\s*n,\s*Charsets\.UTF_8\)/.test(body), '不能逐块 UTF-8 解码');
  assert.match(body, /write\(chunk,\s*0,\s*n\)/, '每块先按字节写进累积缓冲');
  assert.match(body, /String\([^)]*Charsets\.UTF_8\)|\.toString\(Charsets\.UTF_8\)/, '循环结束后一次解码');
  assert.match(body, /MAX_BODY_BYTES/, '字节上限仍要保留');
});
