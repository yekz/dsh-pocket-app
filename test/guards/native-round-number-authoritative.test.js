// 轮号 bug（Kotlin 侧）：历史回放用数组里 user 的序号当轮号，每次分页都从 1 重数。
// 修法：history 的 turn 现在带权威 data.turn，Kotlin 优先读它，没有才退回计数。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const chat = readNative('NativeChatView.kt');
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
  throw new Error('函数没有闭合');
}

test('历史轮号优先用 turn JSON 的权威 turn 字段', () => {
  const render = bodyOf(chat, 'private fun renderHistory(');
  assert.match(render, /optInt\("turn"/, '读历史 turn 的权威轮号');
  assert.match(render, /historyRoundOf\[i\] = /, '轮号写进映射');
  assert.match(render, /权威轮号|authoritative/, '注释写清口径');
});

test('无权威轮号时仍退回 user 计数', () => {
  const render = bodyOf(chat, 'private fun renderHistory(');
  assert.match(render, /historyRoundNo \+= 1/, 'user 计数仍在');
  assert.match(render, /\?\: historyRoundNo|Elvis|取到权威|else/, '权威缺失时回退');
});
