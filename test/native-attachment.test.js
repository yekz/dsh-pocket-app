// 原生会话图片字节端点（先红）：清单在 history 里，字节按 attachment 现取。
// 与排队坞共用宿主 session/attachment 的 wire 形状与 4 MB 上限，单张失败不拖垮图片条。

import test from 'node:test';
import assert from 'node:assert/strict';

import { NATIVE_ATTACHMENT_PATH, createNativeAttachment } from '../lib/native/attachment.mjs';

function fakeRes() {
  return {
    statusCode: null,
    body: null,
    writeHead(status) { this.statusCode = status; },
    end(body) { this.body = body ?? ''; },
  };
}

function fakeReq(body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return { method: 'POST', url: NATIVE_ATTACHMENT_PATH, async *[Symbol.asyncIterator]() { yield text; } };
}

function fakeCtx(handler, calls = []) {
  return {
    get: (name) => (name === 'typertGateway' ? {
      invoke(req) {
        calls.push(req);
        return handler(req);
      },
    } : null),
  };
}

const attachment = { attachmentId: 'img-1', mediaType: 'image/jpeg', bytes: 3 };
const ok = (value) => ({ result: { ok: true, value } });

test('字节端点路径是 /__dsh-pocket/native/attachment', () => {
  assert.equal(NATIVE_ATTACHMENT_PATH, '/__dsh-pocket/native/attachment');
});

test('POST 附件引用走 session/attachment 一次，返回带 mediaType 的 data URL', async () => {
  const calls = [];
  const ctx = fakeCtx(() => ok({ data: 'QUJD' }), calls);
  const res = fakeRes();
  await createNativeAttachment({ ctx }).handleRequest(fakeReq({ sessionId: 's1', attachment }), res);
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.ok, true);
  assert.equal(body.dataUrl, 'data:image/jpeg;base64,QUJD');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].namespace, 'session');
  assert.equal(calls[0].method, 'attachment');
  assert.deepEqual(calls[0].args, { request: { sessionId: 's1', attachment } });
});

test('未知 mediaType 回落 image/png，不让 data URL 拼出非法协议', async () => {
  const ctx = fakeCtx(() => ok({ data: 'QUJD' }));
  const res = fakeRes();
  await createNativeAttachment({ ctx }).handleRequest(
    fakeReq({ sessionId: 's1', attachment: { attachmentId: 'x', mediaType: 'image/svg+xml' } }), res,
  );
  assert.equal(JSON.parse(res.body).dataUrl, 'data:image/png;base64,QUJD');
});

test('非法 base64、超大字节与宿主失败都只回 dataUrl=null', async () => {
  for (const [reply, label] of [
    [ok({ data: 'not base64!!' }), '非法 base64'],
    [ok({ data: 'A'.repeat(4 * 1024 * 1024 + 2) }), '超大'],
    [{ result: { ok: false, error: { code: 'attachment-missing', message: 'gone' } } }, '宿主失败'],
  ]) {
    const res = fakeRes();
    await createNativeAttachment({ ctx: fakeCtx(() => reply) }).handleRequest(
      fakeReq({ sessionId: 's1', attachment }), res,
    );
    assert.equal(res.statusCode, 200, label);
    assert.equal(JSON.parse(res.body).dataUrl, null, label);
  }
});

test('缺 sessionId 或 attachmentId 回 400，不碰宿主', async () => {
  const calls = [];
  for (const bad of [
    { sessionId: '', attachment },
    { sessionId: 's1', attachment: {} },
    { sessionId: 's1' },
  ]) {
    const res = fakeRes();
    await createNativeAttachment({ ctx: fakeCtx(() => ok({}), calls) }).handleRequest(fakeReq(bad), res);
    assert.equal(res.statusCode, 400);
  }
  assert.deepEqual(calls, []);
});
