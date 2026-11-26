// M-9 审计回归：touch 后 broadcast 不能复用事件前就开始的构建。
// 旧构建完成时必须丢弃，不写缓存、不记签名、不推旧 patch。

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import path from 'node:path';

import { createArtifactsHub } from '../lib/artifacts.mjs';

const DEBOUNCE_MS = 10;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fakeReq(url) {
  const req = { url, method: 'GET', headers: {}, on() { return req; } };
  return req;
}

function fakeRes() {
  const res = new EventEmitter();
  res.code = null;
  res.written = '';
  res.destroyed = false;
  res.writeHead = (code) => { res.code = code; return res; };
  res.write = (chunk) => { res.written += String(chunk); return true; };
  res.end = (chunk) => { if (chunk) res.written += String(chunk); return res; };
  return res;
}

function makeHub(loadEvents) {
  const prev = process.env.DSH_POCKET_TEST_ARTIFACTS_DEBOUNCE_MS;
  process.env.DSH_POCKET_TEST_ARTIFACTS_DEBOUNCE_MS = String(DEBOUNCE_MS);
  const hub = createArtifactsHub({
    loadEvents,
    loadChangesSummary: async () => null,
    now: () => 1_000,
    pollMs: 100_000,
    log: { warn() {} },
  });
  if (prev === undefined) delete process.env.DSH_POCKET_TEST_ARTIFACTS_DEBOUNCE_MS;
  else process.env.DSH_POCKET_TEST_ARTIFACTS_DEBOUNCE_MS = prev;
  return hub;
}

const presented = (file) => ({
  type: 'event',
  event: { type: 'deliverables/presented', seq: 1, data: { turn: 1, files: [{ path: file }] } },
});

function patchesOf(text) {
  return [...text.matchAll(/event: patch\ndata: (.+)\n\n/g)].map((m) => JSON.parse(m[1]));
}

test('M-9：touch 期间开始的旧构建不得推陈旧 patch', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  let current = '/w/old.txt';
  const hub = makeHub(async () => {
    calls += 1;
    const value = current; // 构建开始时就固定数据，后到的变更不能被这次构建读到
    if (calls === 2) await gate;
    return [presented(value)];
  });
  const res = fakeRes();
  try {
    await hub.snapshot('s1'); // 首屏快照：old
    await hub.handleRequest(
      fakeReq('/__dsh-pocket/artifacts/stream?session=s1'), res,
    ); // 订阅登记完成，后续 touch 才会触发 broadcast
    current = '/w/new.txt';

    hub.touch({ sessionId: 's1' }); // 清缓存并起一次 gated 构建
    await sleep(DEBOUNCE_MS * 4);
    assert.ok(calls >= 2, '第一次变更后应重新取数');

    hub.touch({ sessionId: 's1' }); // 第二次变更：必须另起新构建，不能复用 gated 的那次
    await sleep(DEBOUNCE_MS * 4);
    release(); // 让事件前开始的旧构建落地
    await sleep(DEBOUNCE_MS * 4);

    assert.ok(calls >= 3, '第二次 touch 后必须真正重新取数');
    const patches = patchesOf(res.written);
    assert.ok(patches.length >= 1, '变更后必须推 patch');
    assert.ok(patches.every((p) => p.artifacts[0].path === path.resolve('/w/new.txt')),
      '不得推出事件前的陈旧产物');
  } finally {
    hub.stop();
  }
});

test('M-9：旧构建不得污染签名与缓存，touch 后 GET 快照取到新数据', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  let current = '/w/old.txt';
  const hub = makeHub(async () => {
    calls += 1;
    const value = current; // 构建开始时就固定数据，后到的变更不能被这次构建读到
    if (calls === 1) await gate;
    return [presented(value)];
  });
  try {
    const first = hub.snapshot('s2');
    await sleep(DEBOUNCE_MS * 2);

    current = '/w/new.txt';
    hub.touch({ sessionId: 's2' });
    release(); // 让事件前开始的构建在 touch 之后落地
    await first;

    const second = await hub.snapshot('s2');
    assert.equal(second.artifacts[0].path, path.resolve('/w/new.txt'),
      '旧构建完成后不得把陈旧内容写回缓存');
  } finally {
    hub.stop();
  }
});
