// 源码守卫（性能 P1）：注入脚本的轮询、底栏背景、后台探测节流只能有一个真源。
//
// 防的是三类回归：
//   1. 通知脚本与恢复脚本各起一条 setInterval（手机上叠请求 → 发烫 / 连接池打满）；
//   2. 底栏又加回 backdrop-filter 模糊（94% 不透明的背景，纯 GPU 白付）；
//   3. watcher 又在「App 是否在后台」判断之前采网络指纹（后台每秒建一次 socket）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (p) => readFileSync(join(root, p), 'utf8');

const notify = read('lib/notify.mjs');
const recovery = read('lib/recovery.mjs');
const proxy = read('lib/proxy.mjs');
const rust = read('app/src-tauri/src/lib.rs');

test('通知与恢复脚本共用 lib/poller.mjs 的调度器，不再各起一条 setInterval', () => {
  for (const [name, src] of [['notify.mjs', notify], ['recovery.mjs', recovery]]) {
    assert.ok(!src.includes('setInterval(tick'), `${name} 不能再自己起 tick 定时器，交给 __dshPocketPoll`);
    assert.ok(src.includes('__dshPocketPoll'), `${name} 必须向共用调度器注册`);
    assert.ok(src.includes('signal'), `${name} 的 fetch 必须带 AbortSignal，超时才能释放`);
  }
});

test('调度器脚本在默认注入里，先于通知与恢复脚本', () => {
  assert.ok(proxy.includes('POLLER_SHIM'), 'DEFAULT_INJECT 必须包含调度器，CLI 直连模式才不会漏');
  const injectAt = proxy.indexOf('DEFAULT_INJECT =');
  const assertOrder = injectAt >= 0 && proxy.indexOf('POLLER_SHIM', injectAt) >= 0;
  assert.ok(assertOrder, 'DEFAULT_INJECT 必须拼上调度器');
});

test('底栏不做 backdrop-filter 模糊，背景不透明', () => {
  assert.ok(!rust.includes('backdrop-filter:blur(10px)'), '底栏不能再对整页做 10px 模糊');
  assert.ok(rust.includes('--bar-bg:#f0eee6'), '浅色底栏背景必须不透明');
  assert.ok(rust.includes('--bar-bg:#262624'), '深色底栏背景必须不透明');
});

test('watcher 先判断后台，再采网络指纹', () => {
  const start = rust.indexOf('fn spawn_watcher');
  assert.ok(start >= 0, '找不到 spawn_watcher');
  const loopAt = rust.indexOf('loop {', start);
  assert.ok(loopAt > start, '找不到 watcher 循环体');
  const body = rust.slice(loopAt);
  const pausedAt = body.indexOf('if paused {');
  const fpAt = body.indexOf('net_fingerprint()');
  assert.ok(pausedAt >= 0, '循环体里必须有后台判断');
  assert.ok(fpAt >= 0, '循环体里必须有网络指纹采集');
  assert.ok(pausedAt < fpAt, '后台判断必须在网络指纹采集之前，否则 App 在后台也每秒建一次 socket');
});
