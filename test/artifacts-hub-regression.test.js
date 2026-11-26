// 产物中枢审计回归：SSE 订阅登记与 GET 快照缓存失效的两条边界。
// 覆盖 lib/artifacts.mjs 的 handleStream / touch / broadcast 三条路径。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import path from 'node:path';

import { createArtifactsHub } from '../lib/artifacts.mjs';

const STREAM_URL = '/__dsh-pocket/artifacts/stream?session=s1';
const DEBOUNCE_MS = 10;

function fakeReq(url = STREAM_URL) {
  const req = new EventEmitter();
  req.url = url;
  req.method = 'GET';
  return req;
}

function fakeRes() {
  const res = new EventEmitter();
  res.code = null;
  res.headers = null;
  res.written = '';
  res.ended = false;
  res.writeHead = (code, headers) => { res.code = code; res.headers = headers; return res; };
  res.write = (chunk) => { res.written += String(chunk); return true; };
  res.end = () => { res.ended = true; return res; };
  return res;
}

function makeHub(overrides = {}) {
  const prev = process.env.DSH_POCKET_TEST_ARTIFACTS_DEBOUNCE_MS;
  process.env.DSH_POCKET_TEST_ARTIFACTS_DEBOUNCE_MS = String(DEBOUNCE_MS);
  const hub = createArtifactsHub({
    loadEvents: async () => [],
    loadChangesSummary: async () => null,
    now: () => 1000,
    pollMs: 100000,
    log: { warn() {} },
    ...overrides,
  });
  // createArtifactsHub 在调用时读取防抖值，创建后即可恢复环境。
  if (prev === undefined) delete process.env.DSH_POCKET_TEST_ARTIFACTS_DEBOUNCE_MS;
  else process.env.DSH_POCKET_TEST_ARTIFACTS_DEBOUNCE_MS = prev;
  return hub;
}

const presented = (file, seq = 1) => ({
  type: 'event',
  event: { type: 'deliverables/presented', seq, data: { turn: 1, files: [{ path: file }] } },
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('H-4：快照构建期间客户端断开，不残留订阅者也不推首帧', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const hub = makeHub({ loadEvents: async () => { await gate; return []; } });
  const req = fakeReq();
  const res = fakeRes();

  const serving = hub.handleRequest(req, res);
  await new Promise((resolve) => setImmediate(resolve));
  req.emit('close'); // 构建尚未完成时连接已断，此时 cleanup 必须已经挂上。
  release();
  await serving;

  assert.equal(hub.subscriberCount, 0, '断开的连接不得在异步构建完成后登记为订阅者');
  assert.ok(!res.written.includes('event: snapshot'), '断开的连接不得收到首帧');
  hub.stop();
});

test('H-4：套接字已销毁且没有 close 事件时，不登记订阅者', async () => {
  const hub = makeHub();
  const req = fakeReq();
  const res = fakeRes();
  res.destroyed = true;

  await hub.handleRequest(req, res);

  assert.equal(hub.subscriberCount, 0, '登记订阅者前必须检查套接字状态');
  assert.ok(!res.written.includes('event: snapshot'), '已销毁的响应不得写入首帧');
  hub.stop();
});

test('H-5：无 SSE 订阅者时 touch 后 GET 快照必须重新取数', async () => {
  let current = '/w/a.txt';
  let loads = 0;
  const hub = makeHub({
    loadEvents: async () => { loads += 1; return [presented(current)]; },
  });

  const first = await hub.snapshot('h1');
  assert.equal(first.artifacts[0].path, path.resolve('/w/a.txt'));
  current = '/w/b.txt';
  hub.touch({ sessionId: 'h1' });
  await sleep(DEBOUNCE_MS * 3);
  const second = await hub.snapshot('h1');

  assert.equal(second.artifacts[0].path, path.resolve('/w/b.txt'), 'touch 必须让无订阅者的缓存失效');
  assert.ok(loads >= 2, 'touch 后应重新取数');
  hub.stop();
});

test('H-5：touch 清空所有会话缓存，但只重建有订阅者的会话', async () => {
  const calls = [];
  let current = 'a';
  const hub = makeHub({
    loadEvents: async (sid) => { calls.push(sid); return [presented(`/w/${sid}-${current}.txt`)]; },
  });

  await hub.snapshot('cold');
  const req = fakeReq('/__dsh-pocket/artifacts/stream?session=live');
  const res = fakeRes();
  await hub.handleRequest(req, res);
  assert.equal(hub.subscriberCount, 1);
  calls.length = 0;

  current = 'b';
  hub.touch({ sessionId: 'cold' });
  await sleep(DEBOUNCE_MS * 3);

  assert.deepEqual(calls, [], 'cold 没有订阅者，touch 不得触发后台重建');
  const cold = await hub.snapshot('cold');
  assert.equal(cold.artifacts[0].path, path.resolve('/w/cold-b.txt'), 'cold 缓存应已失效');
  hub.stop();
});
