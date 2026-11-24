// 落地会话的统一不变量：一次落地 = 打开某台机器的某条会话。
// 每次落地分配递增 epoch；遮罩的揭盖、历史的异步注入都校验 epoch，
// 过期的异步结果不能覆盖新会话，也不能揭掉为更新落地盖的遮罩。
// 这是纯状态机，node:test 直接测；main.js 只做接线。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createLandingCoordinator } from '../app/src/landing-epoch.js';

test('begin 递增 epoch 并盖上遮罩', () => {
  const c = createLandingCoordinator();
  const a = c.begin('s1', 'session-a');
  assert.equal(a.epoch, 1);
  assert.equal(a.serverId, 's1');
  assert.equal(c.isCovered(), true, '落地开始要盖遮罩');
  const b = c.begin('s1', 'session-b');
  assert.equal(b.epoch, 2, '再落地 epoch 递增');
});

test('过期 epoch 不能揭盖（旧的挂载完成不揭新落地的遮罩）', () => {
  const c = createLandingCoordinator();
  const a = c.begin('s1', 'a');
  const b = c.begin('s1', 'b');
  assert.equal(c.reveal(a.epoch), false, '旧 epoch 揭盖应被拒');
  assert.equal(c.isCovered(), true, '遮罩仍盖着，等当前 epoch');
  assert.equal(c.reveal(b.epoch), true, '当前 epoch 揭盖成功');
  assert.equal(c.isCovered(), false);
});

test('isCurrent 只认最新 epoch（过期历史不注入）', () => {
  const c = createLandingCoordinator();
  const a = c.begin('s1', 'a');
  c.begin('s1', 'b');
  assert.equal(c.isCurrent(a.epoch), false, '旧落地已过期');
  assert.equal(c.isCurrent(c.currentEpoch()), true);
});

test('同一 epoch 只能揭一次，重复揭盖无害', () => {
  const c = createLandingCoordinator();
  const a = c.begin('s1', 'a');
  assert.equal(c.reveal(a.epoch), true);
  assert.equal(c.reveal(a.epoch), false, '已揭开再揭返回 false');
  assert.equal(c.isCovered(), false);
});

// ── 接线守卫：epoch 真进了遮罩与历史注入两条路径 ──────────────────────
const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

test('openChatView 用协调器 begin，所有出口都揭盖', () => {
  const main = read('app/src/main.js');
  assert.match(main, /createLandingCoordinator/, 'main.js 要接入落地协调器');
  assert.match(main, /landing\.begin\(/, 'openChatView 要 begin 一次落地');
  assert.match(main, /landing\.reveal\(epoch\)/, '挂载完成后按 epoch 揭盖');
  // 遮罩是 index.html 内联脚本按 pocket_server 设的，chat 落地必须在 openChatView 揭掉；
  // 用 finally 或显式调用，确保 import 失败退回 web 的路径也不会把用户卡在遮罩下。
  const fn = main.slice(main.indexOf('async function openChatView('));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  assert.match(body, /finally/, 'openChatView 要用 finally 保证揭盖，不能只在成功分支揭');
});

test('旧历史注入链路已删除：落地代次只由协调器管理', () => {
  const main = read('app/src/main.js');
  assert.doesNotMatch(main, /history-agent|chat-scroll|run-status/, 'main.js 不再引用已删除的聊天模块');
  assert.equal(existsSync(new URL('../app/src/chat.jsx', import.meta.url)), false, '旧聊天页已删除');
  assert.match(main, /landing\.begin\(/, '落地仍从协调器领取 epoch');
});
