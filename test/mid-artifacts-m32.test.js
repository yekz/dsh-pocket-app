// M-32 审计回归：原生 SSE 回放环必须按会话隔离且有界。
// 别的会话刷帧不能挤掉本会话的待回放帧，重连也不能收到别会话的帧。

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import { createNativeStream, NATIVE_STREAM_PATH } from '../lib/native/stream.mjs';

function replayText(hub, query, lastEventId = 0) {
  const req = new EventEmitter();
  req.url = NATIVE_STREAM_PATH + query;
  if (lastEventId > 0) req.headers = { 'last-event-id': String(lastEventId) };
  const res = new EventEmitter();
  const writes = [];
  res.writeHead = () => {};
  res.write = (chunk) => { writes.push(String(chunk)); return true; };
  res.end = () => {};
  hub.handleRequest(req, res);
  return writes.join('');
}

function countFrames(text, tag) {
  return [...text.matchAll(new RegExp(`"tag":"${tag}"`, 'g'))].length;
}

test('M-32：按会话重连只回放该会话的帧，且不被其它会话挤掉', () => {
  const hub = createNativeStream({ heartbeatMs: 60_000, replayLimit: 8 });
  try {
    hub.push('A', { type: 'x', data: { tag: 'A' } });
    for (let i = 0; i < 20; i += 1) {
      hub.push('B', { type: 'x', data: { tag: 'B', i } });
    }

    const text = replayText(hub, '?session=A');
    assert.equal(countFrames(text, 'A'), 1, '会话 A 的帧不得被会话 B 的刷帧挤出回放环');
    assert.equal(countFrames(text, 'B'), 0, '按会话重连不得回放别会话的帧');
  } finally {
    hub.stop();
  }
});

test('M-32：每个会话的回放环按 replayLimit 封顶', () => {
  const hub = createNativeStream({ heartbeatMs: 60_000, replayLimit: 3 });
  try {
    for (let i = 1; i <= 5; i += 1) {
      hub.push('A', { type: 'x', data: { tag: 'A', i } });
    }
    const text = replayText(hub, '?session=A');
    assert.equal(countFrames(text, 'A'), 3, '单会话回放不超过 replayLimit');
    assert.match(text, /"i":5/, '最新的帧要保留');
    assert.doesNotMatch(text, /"i":2/, '超出上限的老帧要淘汰');
  } finally {
    hub.stop();
  }
});

test('M-32：跟踪的会话数有上限，最老会话的回放环被淘汰', () => {
  // 环容量足够大，证明淘汰来自会话数上限而不是帧数上限。
  const hub = createNativeStream({ heartbeatMs: 60_000, replayLimit: 200 });
  try {
    for (let i = 0; i < 100; i += 1) {
      hub.push(`s${i}`, { type: 'x', data: { tag: `s${i}` } });
    }
    const old = replayText(hub, '?session=s0');
    assert.equal(countFrames(old, 's0'), 0, '超过会话上限后最老会话的环应被淘汰');

    const recent = replayText(hub, '?session=s99');
    assert.equal(countFrames(recent, 's99'), 1, '最近会话的帧仍可回放');
    assert.equal(countFrames(recent, 's0'), 0, '最近会话重连不得回放已淘汰会话的帧');
  } finally {
    hub.stop();
  }
});
