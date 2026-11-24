// 会话图片条数据口径（先红）：从原生历史已经取到的事件窗口折图片引用，
// 清单随 history 响应下发，字节不跟历史一起搬（30 张 × 4 MB 会压垮回环）。
// 口径对齐网页版 dsh-connect-credits 的会话图片条：只认正文块里的 image 引用，
// 按 attachmentId 去重、最新在前、上限 30。

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  NATIVE_HISTORY_PATH,
  createNativeHistory,
  isImageAttachment,
  collectImageAttachments,
  imageAttachmentsFromEvents,
} from '../lib/native/history.mjs';

function imageBlock(id, mediaType = 'image/png') {
  return { type: 'image', attachment: { attachmentId: id, mediaType, bytes: 10 } };
}

function event(type, data) {
  return { type, data, time: 1 };
}

function fakeRes() {
  return {
    statusCode: null,
    body: null,
    writeHead(status) { this.statusCode = status; },
    end(body) { this.body = body ?? ''; },
  };
}

function fakeReq(url) {
  return { method: 'GET', url, async *[Symbol.asyncIterator]() { yield ''; } };
}

function ctxWithEvents(events, calls = []) {
  return {
    get: (name) => (name === 'typertGateway' ? {
      invoke(req) {
        calls.push(req);
        return Promise.resolve({ result: { ok: true, value: { data: 'QUJD' } } });
      },
    } : null),
    apiProxy: {
      sessions: {
        history() {
          return Promise.resolve({ result: { ok: true, value: { events } } });
        },
      },
    },
  };
}

test('认图片块：type=image 带 attachmentId', () => {
  const sink = [];
  collectImageAttachments({ content: [imageBlock('sha256:aa')] }, 0, { visits: 0, max: 100, seen: new Set() }, sink);
  assert.equal(sink.length, 1);
  assert.equal(sink[0].attachmentId, 'sha256:aa');
});

test('认 type=file 且 mediaType 是 image/*，拒绝非图片', () => {
  assert.equal(isImageAttachment({ mediaType: 'image/jpeg' }), true);
  assert.equal(isImageAttachment({ mediaType: 'application/pdf' }), false);
  const sink = [];
  collectImageAttachments(
    { content: [{ type: 'file', attachment: { attachmentId: 'f1', mediaType: 'image/webp' } }] },
    0, { visits: 0, max: 100, seen: new Set() }, sink,
  );
  assert.deepEqual(sink.map((a) => a.attachmentId), ['f1']);
});

test('块外的 attachment 不算正文图，工具入参不进图片条', () => {
  const sink = [];
  collectImageAttachments(
    { type: 'tool/call', arguments: { attachment: { attachmentId: 'x', mediaType: 'image/png' } } },
    0, { visits: 0, max: 100, seen: new Set() }, sink,
  );
  assert.equal(sink.length, 0);
});

test('兼容 content[0].content 再套一层的旧信封', () => {
  const sink = [];
  collectImageAttachments(
    { message: { content: [{ content: [imageBlock('nested')] }] } },
    0, { visits: 0, max: 100, seen: new Set() }, sink,
  );
  assert.deepEqual(sink.map((a) => a.attachmentId), ['nested']);
});

test('循环引用与访问预算不会把扫描转死', () => {
  const loop = { content: [imageBlock('cycle')] };
  loop.self = loop;
  const state = { visits: 0, max: 100, seen: new Set() };
  const sink = [];
  collectImageAttachments(loop, 0, state, sink);
  assert.deepEqual(sink.map((a) => a.attachmentId), ['cycle']);
  assert.ok(state.visits <= state.max);
});

test('清单按 attachmentId 去重、最新在前、上限 30', () => {
  const entries = [];
  for (let i = 0; i < 40; i += 1) {
    entries.push(event('user/message', { content: [imageBlock('img-' + i)] }));
  }
  entries.push(event('tool/result', { content: [imageBlock('img-39'), imageBlock('img-40')] }));
  const list = imageAttachmentsFromEvents(entries);
  assert.equal(list.length, 30);
  assert.equal(list[0].attachmentId, 'img-40');
  assert.equal(list[1].attachmentId, 'img-39');
  assert.equal(new Set(list.map((a) => a.attachmentId)).size, 30);
});

test('清单遇到坏输入回空数组', () => {
  assert.deepEqual(imageAttachmentsFromEvents(null), []);
  assert.deepEqual(imageAttachmentsFromEvents({}), []);
});

test('history 响应带 images 清单，默认不下发任何图片字节', async () => {
  const events = [event('user/message', { content: [imageBlock('img-1')] })];
  const calls = [];
  const res = fakeRes();
  await createNativeHistory({ ctx: ctxWithEvents(events, calls) })
    .handleRequest(fakeReq(`${NATIVE_HISTORY_PATH}?sessionId=s1`), res);
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.ok, true);
  assert.deepEqual(body.images.map((a) => a.attachmentId), ['img-1']);
  assert.deepEqual(calls, [], '清单不能顺便把附件字节取回来');
});

test('mode=images 只回清单，不派生轮次（turns 恒空）', async () => {
  const events = [event('user/message', { content: [imageBlock('img-light')] })];
  const res = fakeRes();
  await createNativeHistory({ ctx: ctxWithEvents(events, []) })
    .handleRequest(fakeReq(`${NATIVE_HISTORY_PATH}?sessionId=s1&mode=images`), res);
  const body = JSON.parse(res.body);
  assert.equal(body.ok, true);
  assert.deepEqual(body.images.map((a) => a.attachmentId), ['img-light']);
  assert.deepEqual(body.turns, [], '轻量模式不回正文轮次');
  assert.equal(body.total, 0);
});

test('失败响应也带 images 空数组，形状与成功响应一致', async () => {
  const ctx = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'get') return () => { throw new Error('no inject'); };
      throw new Error('no inject');
    },
  });
  const res = fakeRes();
  await createNativeHistory({ ctx }).handleRequest(fakeReq(`${NATIVE_HISTORY_PATH}?sessionId=s1`), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: false, turns: [], total: 0, nextBefore: 0, images: [] });
});
