// 原生聊天页底部统计精度守卫。
// updateMeta() 曾用 optLong 读 tokPerSecond，201.4 被截成 201；
// 读数与宿主投影不一致时用户无法判断是不是「数据不对」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const chatView = nativeSource();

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

test('tok/s 按小数读，不再被 optLong 截掉一位小数', () => {
  const body = bodyOf(chatView, 'private fun updateMeta(');
  assert.ok(body.includes('optDouble("tokPerSecond"'), 'tok/s 必须用 optDouble 读取');
  assert.ok(!/optLong\("tokPerSecond"/.test(body), 'tok/s 不能用 optLong');
  assert.ok(body.includes('speedText('), 'tok/s 文本由 speedText 统一格式化');
});

test('speedText 一律取整，不再保留一位小数', () => {
  const body = bodyOf(chatView, 'private fun speedText(');
  assert.doesNotMatch(body, /%\.1f/, 't/s 不保留一位小数');
  assert.match(body, /Math\.round\(tps\)\.toString\(\)/, 't/s 四舍五入成整数文本');
});

test('formatTtft 显示整秒，不再保留一位小数', () => {
  const body = bodyOf(chatView, 'private fun formatTtft(');
  assert.doesNotMatch(body, /%\.1f/, 'TTFT 不保留一位小数');
  assert.match(body, /Math\.round\(ms\.coerceAtLeast\(0\.0\) \/ 1000\.0\)/, '毫秒四舍五入成整秒');
  assert.doesNotMatch(body, /秒/, '统计行不写单位');
});
