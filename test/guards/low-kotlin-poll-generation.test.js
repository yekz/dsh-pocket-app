// L-13：轮询回包放行必须带会话/代次判据。
// 旧会话的慢回包若直接 pollDone(kind)，会把新会话刚 armed 的在途门提前放开，
// 慢链路上两条并发请求的回包就会互相踩。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const controller = readNative('ChatSessionController.kt');
const view = readNative('NativeChatView.kt');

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

test('firePoll 记录会话与代次，过期定时器不放行新门', () => {
  const body = bodyOf(controller, 'fun firePoll(');
  assert.match(body, /val gen = pollGeneration/, '发起时要捕获代次');
  assert.match(body, /val session = sessionIdOf\(\)/, '发起时要捕获会话');
  assert.match(body, /if \(gen != pollGeneration\) return/, '兜底定时器要拒绝过期代次');
});

test('pollDone 带会话 token，过期回包不放行', () => {
  assert.match(controller, /fun pollDone\(kind: Int, sessionId: String\)/, 'pollDone 必须收会话 token');
  const body = bodyOf(controller, 'fun pollDone(kind: Int, sessionId: String)');
  assert.match(body, /sessionId\s*!=\s*pollFireSession\[kind\]/, '会话不符必须拒绝放行');
  assert.match(body, /pollFireGeneration\[kind\]\s*!=\s*pollGeneration/, '代次不符必须拒绝放行');
  assert.match(body, /pollInFlight\[kind\]\s*=\s*false/, '匹配成功才放开在途门');
});

test('换会话/重启轮询推进代次', () => {
  const stop = bodyOf(controller, 'fun stopAllPolls()');
  assert.match(stop, /pollGeneration\s*\+\+/, '停轮询要换代次，旧回包不再匹配');
  const setId = bodyOf(controller, 'fun setSessionId(');
  assert.match(setId, /pollGeneration\s*\+\+/, '换会话身份要换代次');
});

test('原生聊天页六个回包点都传会话 token', () => {
  const calls = view.match(/pollDone\([^\n]*/g) || [];
  assert.equal(calls.length, 6, 'stats/queue/card 各有两个回包点');
  for (const call of calls) {
    assert.match(call, /pollDone\(ChatSessionController\.POLL_\w+, sessionId\)/, '回包点要传捕获的 sessionId：' + call);
  }
});
