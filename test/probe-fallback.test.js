// 线路可达性复核：Rust 主进程的裸 socket 可能被 macOS「本地网络」权限拦下，
// 而 WebView 的网络栈不受该限制。这里测两块纯逻辑：
//   1) webviewProbe —— 借 WebView 的 no-cors fetch 复核一条 URL 能否连上；
//   2) effectiveStatus —— 把复核结果叠加到 Rust 的 LineStatus 上（不改入参、带 TTL）。
// 抽成纯函数是为了能脱离 WebView / Tauri，用 node:test 单测。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectiveStatus, webviewProbe } from '../app/src/probe-fallback.js';

const NOW = 1_700_000_000_000;

test('Rust 判内网不通、WebView 复核通 → 卡片判内网可达', () => {
  const st = {
    lanOk: false, lanMs: 0, wanOk: false, wanMs: 0,
    reachable: false, channel: 'offline', lanNote: '网络不可达', wanNote: '',
  };
  const out = effectiveStatus(st, { lan: { ok: true, ms: 12, at: NOW } }, NOW);
  assert.equal(out.lanOk, true);
  assert.equal(out.lanMs, 12);
  assert.equal(out.reachable, true);
  assert.equal(out.channel, 'lan');
});

test('复核结果过期后不再覆盖 Rust 的不通判定', () => {
  const st = { lanOk: false, wanOk: false, reachable: false, channel: 'offline' };
  const out = effectiveStatus(st, { lan: { ok: true, ms: 12, at: NOW - 120_000 } }, NOW);
  assert.equal(out.lanOk, false);
  assert.equal(out.reachable, false);
});

test('Rust 本来就判通 → 不被复核改写，也不写兜底说明', () => {
  const st = {
    lanOk: true, lanMs: 6, wanOk: false, wanMs: 0,
    reachable: true, channel: 'lan', lanNote: '',
  };
  const out = effectiveStatus(st, { lan: { ok: true, ms: 99, at: NOW } }, NOW);
  assert.equal(out.lanMs, 6);
  assert.equal(out.lanNote, '');
});

test('effectiveStatus 不改动入参', () => {
  const st = { lanOk: false, wanOk: false, reachable: false, channel: 'offline' };
  const snap = JSON.stringify(st);
  effectiveStatus(st, { lan: { ok: true, ms: 1, at: NOW } }, NOW);
  assert.equal(JSON.stringify(st), snap);
});

test('两条都复核为通时内网优先', () => {
  const st = { lanOk: false, wanOk: false, reachable: false, channel: 'offline' };
  const out = effectiveStatus(st, {
    lan: { ok: true, ms: 10, at: NOW }, wan: { ok: true, ms: 20, at: NOW },
  }, NOW);
  assert.equal(out.channel, 'lan');
  assert.equal(out.ms, 10);
});

test('webviewProbe：resolve 即判通，并用 no-cors/no-store 发起', async () => {
  let seen;
  const fetchImpl = async (url, opts) => { seen = { url, opts }; return { ok: false, status: 0 }; };
  const r = await webviewProbe('http://192.168.1.37:3081/?pocket-check=1', { fetchImpl, timeoutMs: 1000 });
  assert.equal(r.ok, true);
  assert.equal(seen.opts.mode, 'no-cors');
  assert.equal(seen.opts.cache, 'no-store');
});

test('webviewProbe：连接失败（reject）判不通', async () => {
  const fetchImpl = async () => { throw new TypeError('Load failed'); };
  const r = await webviewProbe('http://192.168.1.37:3081/?pocket-check=1', { fetchImpl, timeoutMs: 1000 });
  assert.equal(r.ok, false);
});

test('webviewProbe：空 URL 判不通且不发请求', async () => {
  let called = false;
  const r = await webviewProbe('', { fetchImpl: async () => { called = true; }, timeoutMs: 1000 });
  assert.equal(r.ok, false);
  assert.equal(called, false);
});

test('只有中转复核为通时，channel 写 relay 而不是旧的 wan', () => {
  // 线路名只有三个：lan / relay / tailcat。写 wan 会让下游按 LineId::parse 解析失败，
  // 于是「当前线路」落到兜底分支去读内网，切网时误判成线路恢复。
  const st = { lanOk: false, wanOk: false, reachable: false, channel: 'offline' };
  const out = effectiveStatus(st, { wan: { ok: true, ms: 40, at: NOW } }, NOW);
  assert.equal(out.wanOk, true);
  assert.equal(out.channel, 'relay');
  assert.equal(out.ms, 40);
});

test('Tailcat 通时优先于中转，channel 写 tailcat', () => {
  const st = { lanOk: false, wanOk: false, tailcatOk: false, reachable: false, channel: 'offline' };
  const out = effectiveStatus(st, { wan: { ok: true, ms: 40, at: NOW } }, NOW);
  // 复核只补 lan/wan；tailcat 的判定来自 Rust 探测本身
  assert.equal(out.channel, 'relay');
  const up = effectiveStatus({ ...st, tailcatOk: true, tailcatMs: 21 }, {}, NOW);
  assert.equal(up.channel, 'tailcat');
  assert.equal(up.ms, 21);
});
