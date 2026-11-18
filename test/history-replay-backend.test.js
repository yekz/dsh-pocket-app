// 后端历史映射：DSH observation.events → AG-UI Message[]。
// 字段结构来自 DSH 包坐实（history-probe 只读调研），纯函数 node:test 测。

import test from 'node:test';
import assert from 'node:assert/strict';

import { eventsToAguiMessages, createHistoryLoader } from '../lib/history-replay.mjs';

const append = (type, data, time = 1000) => ({ type, data, time, surfaceOp: 'append' });

test('user/message（source.kind=user）映射成 AG-UI user 消息，content-part 拼成文本', () => {
  const events = [
    append('user/message', {
      id: 'u1',
      source: { kind: 'user' },
      content: [{ type: 'text', text: '第一' }, { type: 'text', text: '段' }],
    }, 1234),
  ];
  assert.deepEqual(eventsToAguiMessages(events), [
    { id: 'u1', role: 'user', content: '第一段', metadata: { timestamp: 1234 } },
  ]);
});

test('assistant/message 映射成 AG-UI assistant 消息，取 data.message.id/content', () => {
  const events = [
    append('assistant/message', { message: { id: 'a1', content: '回答内容' } }, 5678),
  ];
  assert.deepEqual(eventsToAguiMessages(events), [
    { id: 'a1', role: 'assistant', content: '回答内容', metadata: { timestamp: 5678 } },
  ]);
});

test('assistant/message 的 content 是 ContentBlock[] 时拼出文本（真机结构，推理块忽略）', () => {
  const events = [
    append('assistant/message', {
      message: {
        id: 'a1',
        content: [
          { type: 'text', text: '第一' },
          { type: 'reasoning', text: '内部思考不算正文' },
          { type: 'text', text: '第二' },
        ],
      },
    }, 5678),
  ];
  assert.deepEqual(eventsToAguiMessages(events), [
    { id: 'a1', role: 'assistant', content: '第一第二', metadata: { timestamp: 5678 } },
  ]);
});

test('只取 append surface 事件，replacement/compaction 等忽略（无标记视为 append）', () => {
  const events = [
    append('assistant/message', { message: { id: 'a1', content: '留' } }),
    { type: 'assistant/message', data: { message: { id: 'a2', content: '丢' } }, time: 2, surfaceOp: 'replace' },
    { type: 'user/message', data: { id: 'u3', source: { kind: 'user' }, content: [{ type: 'text', text: '也留' }] }, time: 3 },
  ];
  const out = eventsToAguiMessages(events);
  assert.equal(out.length, 2, 'append 与无标记的都进回放，replace 排除');
  assert.equal(out[0].id, 'a1');
  assert.equal(out[1].id, 'u3');
});

test('user/message 但 source.kind 非 user（注入/retry）忽略', () => {
  const events = [
    append('user/message', { id: 'u1', source: { kind: 'inject' }, content: [{ type: 'text', text: '注入' }] }),
    append('user/message', { id: 'u2', source: { kind: 'user' }, content: [{ type: 'text', text: '真人' }] }),
  ];
  const out = eventsToAguiMessages(events);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'u2');
});

test('tool/result、system 等非对话 surface 忽略；assistant 纯 toolCalls 保留空 content', () => {
  const events = [
    append('tool/result', { id: 't1' }),
    append('system/message', { id: 's1', content: 'system' }),
    append('assistant/message', { message: { id: 'a1', toolCalls: [{ id: 'c1' }] } }),
  ];
  const out = eventsToAguiMessages(events);
  assert.deepEqual(out, [{ id: 'a1', role: 'assistant', content: '', metadata: { timestamp: 1000 } }]);
});

test('非数组输入、坏 data 都不抛错', () => {
  assert.deepEqual(eventsToAguiMessages(null), []);
  assert.deepEqual(eventsToAguiMessages(undefined), []);
  assert.deepEqual(eventsToAguiMessages([null, {}, append('user/message', {})]), []);
});

const record = (event) => ({ type: 'event', event });
const seqEvents = (events) => events.map((event, i) => record({ ...event, seq: i + 1 }));

const apiCtx = (history) => ({
  get: (name) => (name === 'apiProxy' ? { sessions: { history } } : undefined),
});

test('createHistoryLoader 走 apiProxy.sessions.history 拿首页，返回 messages/hasMore/oldestSeq 且显式传 signal', async () => {
  let called = null;
  const events = seqEvents([
    append('user/message', { id: 'u1', source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }] }, 100),
    append('assistant/message', { message: { id: 'a1', content: '你好呀' } }, 200),
  ]);
  const ctx = apiCtx(async (req, signal) => {
    called = { req, hasSignal: signal !== undefined };
    return { result: { ok: true, value: { events, hasMore: true } } };
  });
  const load = createHistoryLoader(ctx);
  const out = await load({ sessionId: 'session-x', maxMessages: 20 });
  assert.deepEqual(out.messages, [
    { id: 'u1', role: 'user', content: '你好', metadata: { timestamp: 100 } },
    { id: 'a1', role: 'assistant', content: '你好呀', metadata: { timestamp: 200 } },
  ]);
  assert.equal(out.hasMore, true);
  assert.equal(out.oldestSeq, 1, 'oldestSeq 是最小 event.seq，供上拉加载游标');
  assert.equal(called.req.method, 'session.history');
  assert.equal(called.req.payload.sessionId, 'session-x');
  assert.equal(called.req.payload.maxMessages, 20);
  assert.equal(called.hasSignal, true, 'signal 必须显式传，宿主直接读 signal.aborted');
});

test('createHistoryLoader 透传 beforeSeq 游标加载更早一页', async () => {
  let payload = null;
  const ctx = apiCtx(async (req) => {
    payload = req.payload;
    return { result: { ok: true, value: { events: [], hasMore: false } } };
  });
  const load = createHistoryLoader(ctx);
  await load({ sessionId: 'x', beforeSeq: 42, maxMessages: 30 });
  assert.equal(payload.beforeSeq, 42, 'beforeSeq 必须原样透传给宿主');
  assert.equal(payload.maxMessages, 30);
  assert.equal('beforeSeq' in payload, true);
});

test('首页请求不带 beforeSeq 字段（宿主语义：从最新往前）', async () => {
  let payload = null;
  const ctx = apiCtx(async (req) => {
    payload = req.payload;
    return { result: { ok: true, value: { events: [], hasMore: false } } };
  });
  await createHistoryLoader(ctx)({ sessionId: 'x', maxMessages: 20 });
  assert.equal('beforeSeq' in payload, false, '首页不该带 beforeSeq');
});

test('createHistoryLoader 信封 ok:false 或缺服务回空结构不抛错', async () => {
  const fail = createHistoryLoader(apiCtx(async () => ({ result: { ok: false, error: { code: 'E', message: 'bad' } } })));
  const empty = createHistoryLoader({});
  const blank = { messages: [], hasMore: false, oldestSeq: null };
  assert.deepEqual(await fail({ sessionId: 'x' }), blank);
  assert.deepEqual(await empty({ sessionId: 'x' }), blank);
});

test('createHistoryLoader 无 apiProxy 时退回 observeSession.events（旧宿主），hasMore=false，用完释放租约', async () => {
  let released = 0;
  let observedWith = null;
  const events = [
    append('user/message', { id: 'u1', source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }] }, 100),
    append('assistant/message', { message: { id: 'a1', content: '你好呀' } }, 200),
  ];
  const observation = { events, [Symbol.dispose]: () => { released += 1; } };
  const ctx = {
    get: (name) => (name === 'sessionQuery'
      ? { observeSession: async (id, opts) => { observedWith = { id, opts }; return observation; } }
      : undefined),
  };
  const load = createHistoryLoader(ctx);
  const out = await load({ sessionId: 'session-x', maxMessages: 20 });
  assert.deepEqual(out.messages, [
    { id: 'u1', role: 'user', content: '你好', metadata: { timestamp: 100 } },
    { id: 'a1', role: 'assistant', content: '你好呀', metadata: { timestamp: 200 } },
  ]);
  assert.equal(out.hasMore, false);
  assert.equal(out.oldestSeq, null);
  assert.equal(observedWith.opts.projectionMode, 'none', 'history 只需 events，用 none 最省');
  assert.equal(released, 1, '租约必须释放，否则会话被钉在宿主投影缓存');
});
