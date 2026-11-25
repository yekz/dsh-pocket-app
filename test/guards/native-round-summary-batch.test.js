// S2 先红守卫：批量摘要端点与 Kotlin 消费端都要到位，单轮路径不能丢。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const endpoint = read('lib/native/round-summary.mjs');
const stream = read('app/src-tauri/android/native/NativeStreamClient.kt');
const view = read('app/src-tauri/android/native/NativeChatView.kt');

function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `找不到函数：${signature}`);
  const open = source.indexOf('{', start + signature.length - 1);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error(`函数没有闭合：${signature}`);
}

test('端点接受 turns 批量参数，返回 summaries 字典', () => {
  assert.match(endpoint, /turns/, '端点必须读 turns 批量参数');
  assert.match(endpoint, /summaries/, '批量响应必须是 summaries 字典');
  assert.match(endpoint, /historySeqMeta\(events\)/, '缓存代次取自历史水位');
  assert.match(endpoint, /latestSeq/, '缓存键必须含 latestSeq');
});

test('Kotlin 有批量取数方法，历史轮不再逐轮发 GET', () => {
  assert.match(stream, /fun fetchRoundSummaries\(/, 'NativeStreamClient 要有批量方法');
  const load = bodyOf(view, 'private fun loadHistoryRoundSummaries(');
  assert.match(load, /fetchRoundSummaries\(/, '历史轮补卡必须走一次批量请求');
  assert.doesNotMatch(load, /fetchRoundSummary\(/, '历史轮补卡不能再按轮并发 GET');
});

test('实时轮末的单轮取数路径仍在', () => {
  assert.match(stream, /fun fetchRoundSummary\(/, '单轮方法不能删');
  assert.match(view, /fetchRoundSummary\(sessionId, roundNo\)/, '实时轮末仍用单轮路径');
});
