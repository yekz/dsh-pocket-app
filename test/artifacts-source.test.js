// 产物事件取数：session.history 只回可见事件，会漏掉 log-only 的
// deliverables/presented。右栏必须读完整会话日志，否则抽屉恒 0 项。

import test from 'node:test';
import assert from 'node:assert/strict';
import { hostArtifactsSource } from '../lib/index.js';

const presented = {
  type: 'deliverables/presented',
  seq: 12,
  data: { turn: 1, callId: 'c1', files: [{ path: '/w/a.apk' }] },
};

test('完整日志优先：sessionQuery.readSession 的 log-only 交付事件进产物取数', async () => {
  const ctx = {
    apiProxy: { sessions: { history: async () => ({ result: { value: { events: [] } } }) } },
    sessionQuery: { readSession: async () => ({ events: [presented] }) },
  };
  const events = await hostArtifactsSource(ctx).loadEvents('s1', new AbortController().signal);
  assert.deepEqual(events, [presented], 'readSession 的交付事件不能被 history 的空结果盖掉');
});

test('readSession 失败时退回 listEvents，再退回 observeSession', async () => {
  const ctx = {
    apiProxy: { sessions: { history: async () => ({ result: { value: { events: [] } } }) } },
    sessionQuery: {
      readSession: async () => { throw new Error('replay'); },
      listEvents: async () => [presented],
      observeSession: async () => ({ events: [] }),
    },
  };
  const events = await hostArtifactsSource(ctx).loadEvents('s1', new AbortController().signal);
  assert.deepEqual(events, [presented], '完整日志失败仍要从事件列表拿到交付事件');
});
