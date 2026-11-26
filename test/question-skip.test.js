// 跳过的回答契约：每题一条 {id, selected: []}，没有 custom。
// DSH 的 ask_user_question 明确把空 selected 当作「用户跳过」，模型不得再问、
// 也不得当成许可。原生卡点「跳过」就走这条路，桥必须原样放行。
import test from 'node:test';
import assert from 'node:assert/strict';

import { createQuestionBridge } from '../lib/question-bridge.mjs';

const neverNext = () => new Promise(() => {});

test('跳过项带空 selected 也能交回宿主，整批不被 normalizeAnswers 拒收', async () => {
  const bridge = createQuestionBridge();
  const request = {
    agent: { session: { id: 's1' } },
    questions: [
      { id: 'q1', question: '选哪个', options: ['A', 'B'] },
      { id: 'q2', question: '再来一个', options: ['C', 'D'] },
    ],
  };
  const hook = bridge.onRequest(request, neverNext);
  const rpcId = bridge.list('s1')[0].rpcId;
  const skipped = [
    { id: 'q1', selected: [] },
    { id: 'q2', selected: ['C'] },
  ];
  const result = bridge.answer('s1', rpcId, { answers: skipped });
  assert.equal(result.ok, true, '空 selected 是合法答案，不能拒收');
  assert.deepEqual(await hook, { answers: skipped }, '跳过项必须原样保留在整批里');
  assert.equal(bridge.list('s1').length, 0, '跳过也要撤卡');
});

test('空 selected 且带 custom 的不是跳过，桥仍按普通答案放行', async () => {
  const bridge = createQuestionBridge();
  bridge.onRequest({
    agent: { session: { id: 's1' } },
    questions: [{ id: 'q1', question: '选哪个', options: ['A'] }],
  }, neverNext);
  const rpcId = bridge.list('s1')[0].rpcId;
  const answer = { answers: [{ id: 'q1', selected: [], custom: '我自己写' }] };
  assert.equal(bridge.answer('s1', rpcId, answer).ok, true);
});
