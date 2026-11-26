// L-12：整树完成率与行级完成判据同口径。
// 行把 complete 当完成（isDone / rowPercentOf），progressPercent 只数 done/completed，
// 于是「3/3 已完成」的卡顶部还停在 66.7%。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const src = readNative('ToolCallCard.kt');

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

test('progressPercent 复用行级 isDone 判据', () => {
  const body = bodyOf(src, 'fun progressPercent(');
  assert.match(body, /it\.isDone/, '完成率必须复用 ToolCallRow.isDone，不能再手列状态');
  assert.ok(!/status\s*==\s*"done"/.test(body), '完成率里不得再出现手写的 done 状态枚举');
});

test('行级完成判据包含 complete 状态', () => {
  assert.match(src, /val isDone: Boolean[^\n]*"complete"/, 'isDone 要把 complete 当完成');
});
