// L-3 先红：usage 的四个 token 字段都测到 0 是真实读数，不是「没有这个数」。
// 旧 hasAny 要求字段 > 0，于是全零 usage 被塌成全 null，hitPercent 也跟着丢。
// 这里钉住「字段出现」与「字段缺失」必须分开算，且全零不产生 NaN/Infinity。

import test from 'node:test';
import assert from 'node:assert/strict';

import { summarizeRound } from '../lib/round-summary.mjs';

const ZERO = { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 };
const EMPTY = { input: null, cacheRead: null, cacheWrite: null, output: null, total: null, hitPercent: null };

test('四个 token 字段都测到 0 时保留 0，不塌成 null', () => {
  const tokens = summarizeRound({ turn: { usage: { ...ZERO } } }).summary.tokens;
  assert.deepEqual(tokens, {
    input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0, hitPercent: null,
  });
});

test('字段全部缺失仍是 null，不与测到的零混为一谈', () => {
  const tokens = summarizeRound({ turn: { usage: {} } }).summary.tokens;
  assert.deepEqual(tokens, EMPTY);
});

test('全零 token 的 hitPercent 落在 null，不是 NaN 或 Infinity', () => {
  const hp = summarizeRound({ turn: { usage: { ...ZERO } } }).summary.tokens.hitPercent;
  assert.equal(hp, null, '除以零必须安全落到 null');
  assert.ok(!Number.isNaN(hp), '不能出现 NaN');
});

test('多份 usage 全是零时合计仍是 0，不塌成 null', () => {
  const tokens = summarizeRound({ turn: { usages: [{ inputTokens: 0 }, { outputTokens: 0 }] } }).summary.tokens;
  assert.equal(tokens.input, 0);
  assert.equal(tokens.output, 0);
  assert.equal(tokens.total, 0);
  assert.equal(tokens.hitPercent, null);
});

test('零值字段不破坏命中率算式：10 / (90+10+0) = 10%', () => {
  const tokens = summarizeRound({
    turn: { usage: { inputTokens: 90, cacheReadTokens: 10, cacheWriteTokens: 0, outputTokens: 0 } },
  }).summary.tokens;
  assert.equal(tokens.hitPercent, 10);
});
