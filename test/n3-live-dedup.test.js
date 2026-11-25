// N3 审计回归：同一会话的并发读只打一次宿主，事件失效限定到会话，list 有超时门。

import test from 'node:test';
import assert from 'node:assert/strict';

import { createLiveHub, emptyLive, hostLiveSource } from '../lib/live.mjs';

const NOW = 1_800_000_000_000;

test('同一 sessionId 并发 5 个请求只调用一次 readLive（在途去重）', async () => {
  let calls = 0;
  let release;
  const hub = createLiveHub({
    now: () => NOW,
    readLive: async (id) => {
      calls += 1;
      return new Promise((resolve) => { release = () => resolve(emptyLive(id)); });
    },
  });
  const pending = Array.from({ length: 5 }, () => hub.snapshot('s1'));
  assert.equal(calls, 1, '5 个并发请求必须共用一次投影读，现在每个都触发一次');
  release();
  const bodies = await Promise.all(pending);
  assert.equal(bodies.every((b) => b === bodies[0]), true, '并发请求应拿到同一份结果');
  hub.stop();
});

test('touch 只失效指定会话，其他会话仍命中缓存', async () => {
  const reads = [];
  const hub = createLiveHub({ readLive: async (id) => { reads.push(id); return emptyLive(id); } });
  await hub.snapshot('a');
  await hub.snapshot('b');
  hub.touch('a');
  assert.equal(hub.cachedSessions, 1, '只该丢掉 a 的缓存');
  await hub.snapshot('b');
  assert.deepEqual(reads, ['a', 'b'], 'b 不该因为 a 的事件重读');
  hub.stop();
});

test('hostLiveSource 的 sessionController.list 共用短 TTL 结果', async () => {
  let calls = 0;
  let clock = 0;
  const src = hostLiveSource({
    sessionQuery: {
      observeSession: async () => ({ projections: { values: {} }, [Symbol.dispose]() {} }),
    },
    sessionController: { list: async () => { calls += 1; return { items: [] }; } },
  }, { listTtlMs: 1000, now: () => clock });
  await src.readLive('s1');
  await src.readLive('s1');
  assert.equal(calls, 1, '连续两次读不该各列一次全表');
  clock = 1001;
  await src.readLive('s1');
  assert.equal(calls, 2, 'TTL 过后应重新列一次');
});

test('sessionController.list 挂起时超时中断，不把轮询拖死', async () => {
  let aborted = false;
  const src = hostLiveSource({
    sessionQuery: {
      observeSession: async () => ({ projections: { values: {} }, [Symbol.dispose]() {} }),
    },
    sessionController: {
      list: (_opts, signal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')); });
      }),
    },
  }, { listTimeoutMs: 20 });
  const live = await Promise.race([
    src.readLive('s1'),
    new Promise((_resolve, reject) => setTimeout(() => reject(new Error('list 没有超时门')), 300)),
  ]);
  assert.equal(aborted, true, 'list 必须收到带超时的 signal');
  assert.equal(live.available, true, 'list 失败不该拖垮计数本身');
});
