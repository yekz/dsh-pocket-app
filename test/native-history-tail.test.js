// S5 先红：首屏正文只按 limit 派生尾部，不再先读 200 条事件再切出 3 轮。
// images 路径与向上翻页仍用完整窗口；尾部不足时回退全窗，保持 wire 形状与轮数。
import test from 'node:test';
import assert from 'node:assert/strict';

import { createNativeHistory, NATIVE_HISTORY_PATH } from '../lib/native/history.mjs';

function turnEvents(count, seqBase = 1) {
  const events = [];
  for (let i = 1; i <= count; i += 1) {
    events.push({
      seq: seqBase + (i - 1) * 2,
      type: 'user/message', time: i * 1000,
      data: { turn: i, source: { kind: 'user' }, content: [{ type: 'text', text: `问题${i}` }] },
    });
    events.push({
      seq: seqBase + (i - 1) * 2 + 1,
      type: 'assistant/message', time: i * 1000 + 100,
      data: { turn: i, message: { content: [{ type: 'text', text: `答${i}` }] }, usage: { outputTokens: 10 } },
    });
  }
  return events;
}

function fakeRes() {
  return { status: null, body: '', writeHead(code) { this.status = code; }, end(body) { this.body = String(body ?? ''); } };
}

function fakeReq(url) {
  return { method: 'GET', url, async *[Symbol.asyncIterator]() { yield ''; } };
}

/** 记录每次宿主读取的 maxMessages，按调用方提供的函数返回事件。 */
function makeHandler(eventsFor) {
  const payloads = [];
  const ctx = {
    apiProxy: {
      sessions: {
        history(envelope) {
          const payload = envelope.payload;
          payloads.push(payload);
          return Promise.resolve({
            result: { ok: true, value: { events: eventsFor(payload), hasMore: false } },
          });
        },
      },
    },
  };
  return { handler: createNativeHistory({ ctx }), payloads };
}

test('首屏正文请求按 limit 收窄宿主事件窗口', async () => {
  const { handler, payloads } = makeHandler(() => turnEvents(5));
  const res = fakeRes();
  await handler.handleRequest(fakeReq(`${NATIVE_HISTORY_PATH}?sessionId=s1&limit=3`), res);
  assert.equal(res.status, 200);
  assert.equal(payloads.length, 1);
  assert.ok(payloads[0].maxMessages > 0 && payloads[0].maxMessages < 200,
    `首屏只应读尾部事件，实际 maxMessages=${payloads[0].maxMessages}`);
  assert.equal(JSON.parse(res.body).turns.length, 3, 'wire 形状不变，仍回最近 3 轮');
});

test('images 模式保持完整 200 条窗口', async () => {
  const { handler, payloads } = makeHandler(() => turnEvents(5));
  await handler.handleRequest(fakeReq(`${NATIVE_HISTORY_PATH}?sessionId=s1&mode=images`), fakeRes());
  assert.equal(payloads[0].maxMessages, 200, '图片散在更早事件里，不能用正文尾部窗口');
});

test('向上翻页保持完整窗口，翻页游标仍是 beforeSeq', async () => {
  const { handler, payloads } = makeHandler(() => turnEvents(5));
  await handler.handleRequest(fakeReq(`${NATIVE_HISTORY_PATH}?sessionId=s1&beforeSeq=42&limit=3`), fakeRes());
  assert.equal(payloads[0].maxMessages, 200);
  assert.equal(payloads[0].beforeSeq, 42);
});

test('尾部窗口派生不出 limit 轮时回退全窗，首屏不缺轮', async () => {
  const { handler, payloads } = makeHandler((payload) => (
    payload.maxMessages < 200 ? turnEvents(1) : turnEvents(5)
  ));
  const res = fakeRes();
  await handler.handleRequest(fakeReq(`${NATIVE_HISTORY_PATH}?sessionId=s1&limit=3`), res);
  assert.deepEqual(payloads.map((p) => p.maxMessages).filter((n) => n === 200).length, 1, '不足时要再读一次全窗');
  assert.equal(JSON.parse(res.body).turns.length, 3, '回退后仍是完整 3 轮');
});

// 盲区：宿主 hasMore=true 但尾部窗口恰好派生 limit 轮时，nextBefore 被算成 0。
// NativeChatView.kt:1623 只认 nextBefore>0 置 historyHasMore，loadOlderHistory 从此提前返回，
// 更早轮次在原生端永久不可达。修好 nextBefore 后把 todo 去掉即转红为绿。
test('宿主还有更早事件时 nextBefore 不能归零，否则原生端上滑被锁死', async () => {
  const all = [];
  let seq = 1;
  for (let turn = 1; turn <= 5; turn += 1) {
    all.push({
      seq: seq++,
      type: 'user/message',
      time: turn * 1000,
      data: { turn, source: { kind: 'user' }, content: [{ type: 'text', text: `问${turn}` }] },
    });
    for (let i = 1; i < 80; i += 1) {
      all.push({
        seq: seq++,
        type: 'assistant/message',
        time: turn * 1000 + i,
        data: { turn, message: { content: [{ type: 'text', text: `答${turn}-${i}` }] } },
      });
    }
  }
  const ctx = {
    apiProxy: {
      sessions: {
        history(envelope) {
          const payload = envelope.payload;
          const beforeSeq = Number(payload.beforeSeq) || 0;
          const pool = beforeSeq > 0 ? all.filter((e) => e.seq < beforeSeq) : all;
          const events = pool.slice(Math.max(0, pool.length - payload.maxMessages));
          return Promise.resolve({
            result: { ok: true, value: { events, hasMore: events.length < pool.length } },
          });
        },
      },
    },
  };
  const res = fakeRes();
  await createNativeHistory({ ctx }).handleRequest(
    fakeReq(`${NATIVE_HISTORY_PATH}?sessionId=s&limit=3`), res);
  const body = JSON.parse(res.body);
  assert.equal(body.hasMore, true, '尾部窗口之外的更早事件仍然存在');
  assert.equal(body.turns.length, 3, '尾部窗口恰好派生 3 轮，不触发回退全窗');
  assert.ok(body.nextBefore > 0,
    `hasMore=true 时 nextBefore 必须 > 0，否则 Kotlin 把 historyHasMore 置 false 后永不翻页；实际 ${body.nextBefore}`);
  assert.ok(body.nextBeforeSeq > 0,
    `尾部窗口的轮序号会归零，翻页必须带宿主 seq 游标；实际 ${body.nextBeforeSeq}`);

  const olderRes = fakeRes();
  await createNativeHistory({ ctx }).handleRequest(
    fakeReq(`${NATIVE_HISTORY_PATH}?sessionId=s&limit=3&before=3&beforeSeq=${body.nextBeforeSeq}`), olderRes);
  const older = JSON.parse(olderRes.body);
  assert.equal(older.turns.length, 3, '按宿主 seq 取更早一页仍按 limit 返回');
  assert.ok(older.turns[0].turn < body.turns[0].turn, '更早一页的轮号必须小于当前页');
});
