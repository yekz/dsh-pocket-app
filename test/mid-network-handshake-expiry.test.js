// M-2 回归：握手重试窗口到期后 exhausted() 必须放行，不能把 IP 永久锁死。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createHandshakeTracker } from '../lib/proxy.mjs';

test('M-2：exhausted 在窗口过期后不再返回 true', () => {
  const t = createHandshakeTracker({ max: 2, windowMs: 1000 });
  assert.equal(t.record('1.2.3.4', 1000), 1);
  assert.equal(t.record('1.2.3.4', 1100), 2);
  assert.equal(t.exhausted('1.2.3.4', 1100), true, '窗口内仍判定耗尽');
  assert.equal(t.exhausted('1.2.3.4', 2101), false, '超过 1000ms 窗口后必须重新放行');
});

test('M-2：过期记录被 exhausted 清理后重新计数从 1 开始', () => {
  const t = createHandshakeTracker({ max: 2, windowMs: 1000 });
  t.record('5.6.7.8', 1000);
  t.record('5.6.7.8', 1100);
  assert.equal(t.exhausted('5.6.7.8', 2101), false, '过期即放行');
  assert.equal(t.record('5.6.7.8', 2101), 1, '新窗口从 1 开始，而不是接着旧计数');
  assert.equal(t.exhausted('5.6.7.8', 2101), false, '未达上限');
});

test('M-2：窗口内的其它 IP 不受过期检查影响', () => {
  const t = createHandshakeTracker({ max: 1, windowMs: 1000 });
  t.record('stale', 1000);
  t.record('fresh', 2000);
  assert.equal(t.exhausted('stale', 3000), false, 'stale 已过期');
  assert.equal(t.exhausted('fresh', 2500), true, 'fresh 仍在窗口内且已达上限');
});
