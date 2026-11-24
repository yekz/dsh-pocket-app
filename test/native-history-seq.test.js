// 原生历史游标的纯函数与端点形状：给手机侧落盘提供跨重启可用的宿主 seq。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createNativeHistory,
  eventsAfterSeq,
  historySeqMeta,
  NATIVE_HISTORY_PATH,
} from '../lib/native/history.mjs';

const reqOf = (params = '') => ({ url: NATIVE_HISTORY_PATH + '?sessionId=s1' + params });
const resOf = () => ({
  status: 0,
  headers: null,
  body: '',
  writeHead(status, headers) { this.status = status; this.headers = headers; },
  end(body) { this.body = String(body); },
});
const userEvent = (seq) => ({
  type: 'user/message', seq, time: seq * 10,
  data: { source: { kind: 'user' }, content: '问题' + seq },
});

function ctxWith(events, hasMore = false) {
  let payload = null;
  const apiProxy = {
    sessions: {
      history(req) {
        payload = req.payload;
        return { result: { ok: true, value: { events, hasMore } } };
      },
    },
  };
  return { ctx: { get: (name) => (name === 'apiProxy' ? apiProxy : null) }, payloadOf: () => payload };
}

test('historySeqMeta 空事件回零水位，不编造 seq', () => {
  assert.deepEqual(historySeqMeta([]), { latestSeq: 0, oldestSeq: 0 });
});

test('historySeqMeta 取整数 seq 的最大与最小，忽略坏值', () => {
  const events = [{ seq: 7 }, { seq: 3 }, { seq: 'x' }, {}, { seq: 9 }];
  assert.deepEqual(historySeqMeta(events), { latestSeq: 9, oldestSeq: 3 });
});

test('eventsAfterSeq 只留大于游标的事件', () => {
  const events = [userEvent(3), userEvent(7), userEvent(9)];
  assert.deepEqual(eventsAfterSeq(events, 7).map((e) => e.seq), [9]);
  assert.deepEqual(eventsAfterSeq(events, 0).map((e) => e.seq), [3, 7, 9]);
});

test('历史回包带 latestSeq / oldestSeq / hasMore，供手机侧对账', async () => {
  const { ctx } = ctxWith([userEvent(3), userEvent(7)], true);
  const res = resOf();
  await createNativeHistory({ ctx }).handleRequest(reqOf('&limit=8'), res);
  const body = JSON.parse(res.body);
  assert.equal(body.ok, true);
  assert.equal(body.latestSeq, 7, '水位取本窗口最大宿主 seq');
  assert.equal(body.oldestSeq, 3, '起点取本窗口最小宿主 seq');
  assert.equal(body.hasMore, true, '透传宿主的 hasMore');
});

test('afterSeq 在插件侧过滤，不把不支持的游标透传宿主', async () => {
  const { ctx, payloadOf } = ctxWith([userEvent(3), userEvent(7), userEvent(9)]);
  const res = resOf();
  await createNativeHistory({ ctx }).handleRequest(reqOf('&afterSeq=7&limit=8'), res);
  const body = JSON.parse(res.body);
  assert.deepEqual(payloadOf(), { sessionId: 's1', maxMessages: 200 }, '宿主只认 maxMessages 与 beforeSeq');
  assert.equal(body.latestSeq, 9, '元数据仍按完整窗口算');
  assert.equal(body.turns.length, 1, '游标之前的轮次不下发');
  assert.equal(body.turns[0].text, '问题9');
});

test('POST 从 JSON body 读 sessionId / beforeSeq / afterSeq / limit，语义与 GET 一致', async () => {
  const { ctx, payloadOf } = ctxWith([userEvent(3), userEvent(7), userEvent(9)], true);
  const res = resOf();
  const req = {
    url: NATIVE_HISTORY_PATH,
    method: 'POST',
    async *[Symbol.asyncIterator]() {
      yield JSON.stringify({ sessionId: 's1', beforeSeq: 10, afterSeq: 7, limit: 2 });
    },
  };
  await createNativeHistory({ ctx }).handleRequest(req, res);
  assert.deepEqual(payloadOf(), { sessionId: 's1', maxMessages: 200, beforeSeq: 10 });
  const body = JSON.parse(res.body);
  assert.equal(body.ok, true);
  assert.equal(body.latestSeq, 9, '水位按完整窗口算');
  assert.equal(body.turns.length, 1, 'afterSeq 仍在插件侧过滤正文');
  assert.equal(body.turns[0].text, '问题9');
});

test('POST 请求体不是 JSON 对象时回 400，不把坏请求当空会话', async () => {
  const { ctx } = ctxWith([]);
  const res = resOf();
  const req = {
    url: NATIVE_HISTORY_PATH,
    method: 'POST',
    async *[Symbol.asyncIterator]() { yield 'not-json'; },
  };
  await createNativeHistory({ ctx }).handleRequest(req, res);
  assert.equal(res.status, 400, '坏 body 必须明确拒绝');
  assert.equal(JSON.parse(res.body).ok, false);
});

test('beforeSeq 透传宿主，回包给下一页使用的起点游标', async () => {
  const { ctx, payloadOf } = ctxWith([userEvent(1), userEvent(2)], true);
  const res = resOf();
  await createNativeHistory({ ctx }).handleRequest(reqOf('&beforeSeq=10&limit=2'), res);
  assert.deepEqual(payloadOf(), { sessionId: 's1', maxMessages: 200, beforeSeq: 10 });
  const body = JSON.parse(res.body);
  assert.equal(body.nextBeforeSeq, 1, '下一页从本窗口最早 seq 接着拉');
  assert.equal(body.hasMore, true);
});
