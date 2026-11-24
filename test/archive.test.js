// 归档端点：原生模式的会话归档唯一写入口。
// 守卫的是「写宿主注册表 + 统一鉴权前置 + 输入校验 + 失败不改本地状态」。

import test from 'node:test';
import assert from 'node:assert/strict';
import { createArchiveHandler, ARCHIVE_PATH, validSessionId } from '../lib/archive.mjs';

function fakeRes() {
  return {
    status: 0,
    body: '',
    headersSent: false,
    writeHead(status) { this.status = status; },
    end(text) { this.body = text ?? ''; },
  };
}

function fakeReq({ method = 'POST', body = '{}', path = ARCHIVE_PATH } = {}) {
  const chunks = [Buffer.from(body)];
  return {
    method,
    url: `${path}?token=x`,
    async *[Symbol.asyncIterator]() { for (const c of chunks) yield c; },
  };
}

test('session id 只接受可见字符与合理长度', () => {
  assert.equal(validSessionId('session-8e207665-41b5-44bf-98d2-a8b79ff08017'), true);
  assert.equal(validSessionId(''), false);
  assert.equal(validSessionId('a\nb'), false);
  assert.equal(validSessionId('x'.repeat(201)), false);
  assert.equal(validSessionId(42), false);
});

test('POST 合法 id 调宿主 archiveSession 并回 ok', async () => {
  const calls = [];
  let touched = 0;
  const handler = createArchiveHandler({
    ctx: { get: (name) => (name === 'workspaceRegistry' ? {
      archiveSession: async (id, options) => calls.push([id, options]),
    } : null) },
    touch: () => { touched += 1; },
  });
  const res = fakeRes();
  await handler.handleRequest(fakeReq({ body: JSON.stringify({ sessionId: 'session-abc' }) }), res);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, sessionId: 'session-abc' });
  assert.deepEqual(calls, [['session-abc', {}]]);
  assert.equal(touched, 1, '写成功后要让会话中枢重画，抽屉才拿得到宿主确认');
});

test('GET 与别的路径不写宿主', async () => {
  const calls = [];
  const handler = createArchiveHandler({
    ctx: { get: () => ({ archiveSession: async (id) => calls.push(id) }) },
  });
  const get = fakeRes();
  await handler.handleRequest(fakeReq({ method: 'GET' }), get);
  assert.equal(get.status, 405);
  const other = fakeRes();
  await handler.handleRequest(fakeReq({ path: '/__dsh-pocket/other' }), other);
  assert.equal(other.status, 404);
  assert.deepEqual(calls, []);
});

test('坏 id / 坏 JSON / 宿主缺失都不写宿主', async () => {
  const calls = [];
  const handler = createArchiveHandler({
    ctx: { get: () => ({ archiveSession: async (id) => calls.push(id) }) },
  });
  for (const body of ['{"sessionId":"a\\nb"}', '{bad', '{}']) {
    const res = fakeRes();
    await handler.handleRequest(fakeReq({ body }), res);
    assert.ok(res.status >= 400 && res.status < 500);
  }
  const missing = fakeRes();
  await createArchiveHandler({ ctx: { get: () => null } })
    .handleRequest(fakeReq({ body: '{"sessionId":"abc"}' }), missing);
  assert.equal(missing.status, 503);
  assert.deepEqual(calls, []);
});

test('宿主拒绝活动会话时回 409，不把失败伪装成成功', async () => {
  const handler = createArchiveHandler({
    ctx: { get: () => ({ archiveSession: async () => { throw Object.assign(new Error('active'), { code: 'workspace/session-active' }); } }) },
  });
  const res = fakeRes();
  await handler.handleRequest(fakeReq({ body: '{"sessionId":"abc"}' }), res);
  assert.equal(res.status, 409);
  assert.deepEqual(JSON.parse(res.body), { ok: false, error: 'session-active' });
});
