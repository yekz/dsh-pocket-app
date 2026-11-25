// 轮号 bug：曾总是显示第 1 轮。根因是用 200 条事件窗口里的真人 user 数当轮号，
// 每次取数窗口一变就重新从 1 数。宿主事件自带权威 data.turn，应优先用它。
import test from 'node:test';
import assert from 'node:assert/strict';

let mod;
try { mod = await import('../lib/round-summary.mjs'); } catch { mod = null; }

function userTurn(text, time = 1000) {
  // 宿主 UserMessage 不带 turn，权威轮号在后续 assistant/message.data.turn。
  return { type: 'user/message', time, data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } };
}
function assistantTurn(turn, usage) {
  return {
    type: 'assistant/message', time: 2000,
    data: { turn, message: { content: [{ type: 'text', text: '答' }] }, usage },
  };
}

/** 通过 handler 走完整链路拿 round（注入假 nativeHistory / artifactsHub）。 */
async function roundOf(events, turnParam = null) {
  const nativeMod = await import('../lib/native/round-summary.mjs');
  const hub = { snapshot: async () => ({ artifacts: [] }) };
  const nh = { readEvents: async () => ({ ok: true, events }) };
  const handler = nativeMod.createNativeRoundSummary({ nativeHistory: nh, artifactsHub: hub });
  const url = new URL('http://x/__dsh-pocket/native/round-summary?sessionId=s1');
  if (turnParam !== null) url.searchParams.set('turn', String(turnParam));
  const chunks = [];
  const res = {
    writeHead() {},
    end(text) { chunks.push(text); },
  };
  await handler.handleRequest({ url: String(url), method: 'GET' }, res);
  return JSON.parse(chunks.join(''));
}

test('权威 data.turn 存在时 round 用它，不受窗口内 user 数影响', async () => {
  const events = [
    userTurn('第 7 轮的问题'),
    assistantTurn(7, { inputTokens: 10, outputTokens: 5 }),
  ];
  const out = await roundOf(events);
  assert.equal(out.ok, true);
  assert.equal(out.summary.round, 7, 'round 应等于宿主 data.turn，不是窗口里的第 1 个 user');
});

test('窗口里有多个历史轮时取最新一个的权威轮号', async () => {
  const events = [
    userTurn('第 5 轮'), assistantTurn(5, { inputTokens: 10, outputTokens: 5 }),
    userTurn('第 6 轮'), assistantTurn(6, { inputTokens: 10, outputTokens: 5 }),
  ];
  const out = await roundOf(events);
  assert.equal(out.summary.round, 6, '缺省取最新轮 6');
});

test('按权威轮号精确取历史轮', async () => {
  const events = [
    userTurn('第 5 轮'), assistantTurn(5, { inputTokens: 10, outputTokens: 5 }),
    userTurn('第 6 轮'), assistantTurn(6, { inputTokens: 20, outputTokens: 8 }),
  ];
  const out = await roundOf(events, 5);
  assert.equal(out.summary.round, 5);
  assert.equal(out.summary.tokens.input, 10, '取到第 5 轮的 usage');
});

test('没有权威 turn 时退回窗口内 user 计数，保持旧行为', async () => {
  const events = [
    userTurn('问题'), assistantTurn(undefined, { inputTokens: 10, outputTokens: 5 }),
  ];
  const out = await roundOf(events);
  assert.equal(out.summary.round, 1, '无权威轮号时退回 1-based 计数');
});
