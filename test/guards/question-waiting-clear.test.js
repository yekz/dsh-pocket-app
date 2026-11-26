// 守卫：作答成功必须当场灭问号，不能只等宿主晚到的 tool/result。
// 截图场景里回答后抽屉仍亮红问号；根因是提问桥结算了卡，却没通知 notify 的 waiting 信号。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const index = readFileSync(new URL('lib/index.js', root), 'utf8');
const notify = readFileSync(new URL('lib/notify.mjs', root), 'utf8');

test('answerQuestion 成功后调 notify.clearWaiting', () => {
  const start = index.indexOf('answerQuestion:');
  assert.notEqual(start, -1, '装配层要有 answerQuestion');
  const body = index.slice(start, start + 600);
  assert.match(body, /clearWaiting/, '作答成功要通知 notify 清 waiting');
  assert.match(body, /questionBridge\.answer/, '清信号前先让提问桥结算');
});

test('notify 认得 user-question-reply 的晚答', () => {
  assert.match(notify, /user-question-reply/, '超时后补答也要按 callId 清 waiting');
});
