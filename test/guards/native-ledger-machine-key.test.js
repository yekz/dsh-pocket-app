// B1：账本按 (机器, 会话) 索引。两台机器同 id 会话不能互相串已读、已点、提醒。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

test('账本使用机器加会话的复合键', () => {
  const src = readNative('SessionLedger.kt');
  assert.match(src, /SessionKey/, '账本键要有机器维度');
});

test('账本不再用裸 sessionId 当三张表的键', () => {
  const src = readNative('SessionLedger.kt');
  for (const field of ['announced', 'seenAt', 'actionedAt', 'engaged']) {
    const at = src.indexOf(`private val ${field}`);
    assert.notEqual(at, -1, `找不到账本字段：${field}`);
    const line = src.slice(at, src.indexOf('\n', at));
    assert.doesNotMatch(line, /HashMap<String,|HashSet<String>/, `${field} 不能是裸字符串键`);
  }
});
