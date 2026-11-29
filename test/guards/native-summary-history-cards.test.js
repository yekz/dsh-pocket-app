// 历史会话也要出总结卡：用户预期「每一轮完成会话后面都有」，不只是实时轮。
// 现状：卡片唯一绘制点在 finishTurn()（实时 turn/end），历史回放 buildHistoryTurn 不画。
// 修法：历史回放收集每轮的 Turn 与真人轮号，画完后按轮拉摘要回填卡片。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const chat = readNative('NativeChatView.kt');

function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数：' + signature);
  const open = source.indexOf('{', start + signature.length);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error('函数没有闭合：' + signature);
}

test('buildHistoryTurn 返回 Turn 供历史卡片回填', () => {
  const sig = 'private fun buildHistoryTurn(';
  assert.match(chat, /private fun buildHistoryTurn\([^)]*\)\s*:\s*Turn\?/, '历史建轮函数要返回 Turn?');
  const body = bodyOf(chat, sig);
  assert.match(body, /return block/, 'assistant 轮返回建好的 Turn');
  assert.match(body, /return null/, 'user 轮返回 null');
});

test('历史回放收集每轮 Turn 与轮号', () => {
  const render = bodyOf(chat, 'private fun renderHistory(');
  assert.match(render, /historyCardTargets/, '要有历史卡片目标集合');
  assert.match(render, /buildHistoryTurn\(\s*turn[^;]*?\)/, '建轮：每轮历史都经 buildHistoryTurn');
  assert.match(render, /historyCardTargets\.add\(/, '建轮结果入集合');
  assert.match(render, /userCount|roundNo|historyRound/, '按真人轮号记账');
});

test('历史画完后按轮拉摘要回填卡片', () => {
  const render = bodyOf(chat, 'private fun renderHistory(');
  assert.match(render, /loadHistoryRoundSummaries\(/, '画完调用历史摘要回填');
  const load = bodyOf(chat, 'private fun loadHistoryRoundSummaries(');
  assert.match(load, /fetchRoundSummaries\(/, '历史轮一次批量取数，不按轮发 GET');
  assert.match(load, /renderRoundSummary\(/, '复用现有画卡');
  assert.match(load, /historyRenderGen/, '换代次作废旧回包');
  assert.match(load, /session\.belongsTo\(/, '换会话不画到新会话');
});

test('进行中会话不给历史尾部未结束轮补总结卡', () => {
  const render = bodyOf(chat, 'private fun renderHistory(');
  assert.match(render, /val runningTail = busy/, '用会话运行态识别尾部未结束轮');
  const chunk = bodyOf(chat, 'fun drawChunk(');
  assert.match(chunk, /built != null && roundNo != null && !\(runningTail && i == lastAssistant\)/,
    '未结束轮不进补卡集合，等 turn/end 由 finishTurn 出卡');
});

test('历史卡片不新开 SSE，不破坏单读者守卫', () => {
  const load = bodyOf(chat, 'private fun loadHistoryRoundSummaries(');
  assert.doesNotMatch(load, /NativeStreamClient\(/, '不新建流客户端');
  assert.doesNotMatch(load, /STREAM_PATH|text\/event-stream/, '不订阅新流');
});

test('实时轮末路径与顶栏提示互不干扰', () => {
  const finish = bodyOf(chat, 'private fun finishTurn()');
  assert.match(finish, /fetchRoundSummary\(sessionId, roundNo\)/, '实时路径不删，轮号取会话累计');
  assert.match(chat, /shell\.promptHint = text/, '顶栏提示路径仍在');
});
