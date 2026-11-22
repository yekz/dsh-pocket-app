// 原生聊天页底部统计精度守卫。
// updateMeta() 曾用 optLong 读 tokPerSecond，201.4 被截成 201；
// 读数与宿主投影不一致时用户无法判断是不是「数据不对」。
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

test('tok/s 按小数读，不再被 optLong 截掉一位小数', () => {
  const body = bodyOf(chatView, 'private fun updateMeta(');
  assert.ok(body.includes('optDouble("tokPerSecond"'), 'tok/s 必须用 optDouble 读取');
  assert.ok(!/optLong\("tokPerSecond"/.test(body), 'tok/s 不能用 optLong');
  assert.ok(body.includes('speedText('), 'tok/s 文本由 speedText 统一格式化');
});

test('speedText 整数不补 .0，小数保留一位', () => {
  const body = bodyOf(chatView, 'private fun speedText(');
  assert.ok(body.includes('%.1f'), '小数值保留一位小数');
  assert.ok(body.includes('round'), '整数值走整数分支，避免 201.0 tok/s');
});
