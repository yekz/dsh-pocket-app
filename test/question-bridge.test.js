// 提问桥：宿主 user-questions/request 是 waterfall 钩子，必须返回答案才不崩。
//
// 背景（真机坐实）：lib/index.js 原来只记账、箭头函数返回 undefined，宿主工具读到
// `undefined.answers` 直接报 "Cannot read properties of undefined (reading 'answers')"，
// 模型那一轮就废了。正确做法照 dsh-mobile-plugin 的 questions.js：prepend 钩子自己铸
// rpcId 建挂起项，返回「手机答案」与「下游答案」的竞速 Promise。
import test from 'node:test';
import assert from 'node:assert/strict';

import { createQuestionBridge } from '../lib/question-bridge.mjs';

/** 造一个永远不 resolve 的 next，代表「下游（桌面窗口）还没答」。 */
const neverNext = () => new Promise(() => {});

/** 等一小段时间，用来确认某个 Promise 确实还挂着。 */
const tick = () => new Promise((r) => setTimeout(r, 20));

function reqOf(sessionId, questions = [{ id: 'q1', question: '选哪个', options: ['A', 'B'] }]) {
  return { agent: { session: { id: sessionId } }, questions };
}

test('onRequest 返回挂起的 Promise，不是 undefined', async () => {
  const bridge = createQuestionBridge();
  const result = bridge.onRequest(reqOf('s1'), neverNext);
  assert.ok(result instanceof Promise, '必须返回 Promise，返回 undefined 会让宿主工具崩溃');
  let settled = false;
  result.then(() => { settled = true; }, () => { settled = true; });
  await tick();
  assert.equal(settled, false, '没人回答时这条提问必须一直挂着');
});

test('卡带自己铸的 rpcId，问题与选项原样给前端', async () => {
  const bridge = createQuestionBridge();
  bridge.onRequest(reqOf('s1', [{ id: 'q1', question: '选哪个', header: '确认', options: ['A', 'B'], multiSelect: false }]), neverNext);
  const cards = bridge.list('s1');
  assert.equal(cards.length, 1);
  assert.match(cards[0].rpcId, /^q-/, 'rpcId 必须由本桥铸（宿主不再给可作答的帧级 id）');
  assert.equal(cards[0].sessionId, 's1');
  assert.equal(cards[0].questions[0].question, '选哪个');
  assert.deepEqual(cards[0].questions[0].options, ['A', 'B']);
});

test('answer 把回答交回钩子，卡同时撤下', async () => {
  const bridge = createQuestionBridge();
  const hook = bridge.onRequest(reqOf('s1'), neverNext);
  const rpcId = bridge.list('s1')[0].rpcId;
  const r = bridge.answer('s1', rpcId, { answers: [{ id: 'q1', selected: ['A'] }] });
  assert.equal(r.ok, true);
  const got = await hook;
  assert.deepEqual(got, { answers: [{ id: 'q1', selected: ['A'] }] }, '钩子必须拿到宿主期望的 {answers} 形状');
  assert.equal(bridge.list('s1').length, 0, '答完卡要撤');
});

test('下游先答时用下游的答案，卡也撤下', async () => {
  const bridge = createQuestionBridge();
  const downstream = { answers: [{ id: 'q1', selected: ['B'] }] };
  const hook = bridge.onRequest(reqOf('s1'), () => Promise.resolve(downstream));
  assert.deepEqual(await hook, downstream);
  assert.equal(bridge.list('s1').length, 0);
});

test('下游报 NO_PROVIDER 不算结论：继续等手机答', async () => {
  const bridge = createQuestionBridge();
  const noProvider = Object.assign(new Error('no answerer'), { code: 'NO_PROVIDER' });
  const hook = bridge.onRequest(reqOf('s1'), () => Promise.reject(noProvider));
  let settled = false;
  hook.then(() => { settled = true; }, () => { settled = true; });
  await tick();
  assert.equal(settled, false, '桌面没开不算有人答，不能把提问判成跳过');
  assert.equal(bridge.list('s1').length, 1, '卡要留着等人回来');
  const rpcId = bridge.list('s1')[0].rpcId;
  bridge.answer('s1', rpcId, { answers: [{ id: 'q1', selected: ['A'] }] });
  assert.deepEqual(await hook, { answers: [{ id: 'q1', selected: ['A'] }] });
});

test('宿主取消（signal abort）时钩子按原原因抛出，卡撤下', async () => {
  const bridge = createQuestionBridge();
  const controller = new AbortController();
  const request = { ...reqOf('s1'), signal: controller.signal };
  const hook = bridge.onRequest(request, neverNext);
  const reason = new Error('这一轮被中止');
  controller.abort(reason);
  await assert.rejects(() => hook, /这一轮被中止/);
  assert.equal(bridge.list('s1').length, 0);
});

test('没有 sessionId 的请求直接交给下游，不建卡', async () => {
  const bridge = createQuestionBridge();
  const downstream = { answers: [] };
  const hook = bridge.onRequest({ questions: [] }, () => Promise.resolve(downstream));
  assert.deepEqual(await hook, downstream);
  assert.equal(bridge.list().length, 0);
});

test('回答形状不合法时拒收，卡仍挂着', () => {
  const bridge = createQuestionBridge();
  bridge.onRequest(reqOf('s1'), neverNext);
  const rpcId = bridge.list('s1')[0].rpcId;
  assert.throws(() => bridge.answer('s1', rpcId, { answers: [] }), /答案/);
  assert.throws(() => bridge.answer('s1', rpcId, { answers: [{ id: 'q1', selected: 'A' }] }), /答案/);
  assert.throws(() => bridge.answer('s1', rpcId, { answers: [{ id: 'qX', selected: ['A'] }] }), /答案/);
  assert.equal(bridge.list('s1').length, 1, '拒收不能把卡撤掉');
});

test('答不存在的 rpcId 报 not-pending', () => {
  const bridge = createQuestionBridge();
  assert.throws(() => bridge.answer('s1', 'q-missing', { answers: [] }), (err) => err.code === 'not-pending');
});

test('intent 只留 kind 与 approve，不外泄宿主内部键', () => {
  const bridge = createQuestionBridge();
  bridge.onRequest(reqOf('s1', [
    { id: 'q1', question: '执行计划？', intent: { kind: 'plan-review', approve: '允许执行', callId: 'secret' } },
  ]), neverNext);
  const q = bridge.list('s1')[0].questions[0];
  assert.deepEqual(q.intent, { kind: 'plan-review', approve: '允许执行' });
});
