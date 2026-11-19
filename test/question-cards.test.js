// 提问卡收集器：订阅宿主 user-questions/request 攒卡，resolved 清卡。
import test from 'node:test';
import assert from 'node:assert/strict';

import { createQuestionCardCollector } from '../lib/agui-capabilities.mjs';

test('onRequest 攒卡，带问题与选项', () => {
  const c = createQuestionCardCollector();
  c.onRequest({ rpcId: 'r1', sessionId: 's1', questions: [
    { id: 'q1', question: '选哪个', header: '确认', options: ['A', 'B'], multiSelect: false },
  ] });
  const cards = c.list('s1');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].rpcId, 'r1');
  assert.equal(cards[0].questions[0].question, '选哪个');
  assert.deepEqual(cards[0].questions[0].options, ['A', 'B']);
});

test('list 按 sessionId 过滤', () => {
  const c = createQuestionCardCollector();
  c.onRequest({ rpcId: 'r1', sessionId: 's1', questions: [] });
  c.onRequest({ rpcId: 'r2', sessionId: 's2', questions: [] });
  assert.equal(c.list('s1').length, 1);
  assert.equal(c.list('s2').length, 1);
  assert.equal(c.list('s3').length, 0);
  assert.equal(c.list().length, 2, '不带 sessionId 返回全部');
});

test('onResolved 用 questionRpcId 清卡', () => {
  const c = createQuestionCardCollector();
  c.onRequest({ rpcId: 'r1', sessionId: 's1', questions: [] });
  c.onResolved({ questionRpcId: 'r1' });
  assert.equal(c.list('s1').length, 0);
});

test('缺 rpcId 的事件忽略，不抛错', () => {
  const c = createQuestionCardCollector();
  c.onRequest({ sessionId: 's1' });
  c.onResolved({});
  assert.equal(c.list().length, 0);
});
