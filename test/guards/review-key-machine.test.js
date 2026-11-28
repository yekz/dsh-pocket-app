// 回归：待查看判定必须按「会话所属机器」查账本，不能用当前机器。
// B1 把账本改成 (machine, sessionId) 复合键后，awaitingReview 漏传 serverId，
// 导致非当前机器的历史会话全部被判为待查看，涌进「进行中」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = () => readFileSync(new URL('../../app/src-tauri/android/native/SessionLedger.kt', import.meta.url), 'utf8');

function bodyOf(source, signature) {
  const at = source.indexOf(signature);
  assert.notEqual(at, -1, `找不到：${signature}`);
  const open = source.indexOf('{', at + signature.length);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error(`没有闭合：${signature}`);
}

test('awaitingReview 接受所属机器参数', () => {
  assert.match(src(), /fun awaitingReview\(session: SessionRow, serverId: String/);
});

test('待查看查账本用所属机器而非当前机器', () => {
  const body = bodyOf(src(), 'fun awaitingReview(');
  assert.doesNotMatch(body, /seenAt\[keyOf\(session\.id\)\]/, '不能用 keyOf 当前机器');
  assert.match(body, /seenAt\[SessionKey\(serverId, session\.id\)\]/, '用所属机器查');
});

test('stateOf 把所属机器传给 awaitingReview', () => {
  const body = bodyOf(src(), 'fun stateOf(');
  assert.match(body, /awaitingReview\(session, serverId\)/, 'serverId 必须传下去');
});
