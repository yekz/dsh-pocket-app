// 原生提问卡：每题先选中、统一提交全部题目答案。
// 回归背景：旧实现单选一点就提交单题，多题卡被 normalizeAnswers 以
// 「每题恰好一条 {id, selected[]}」拒绝；且没有选中态，用户以为选不了。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const sheets = readFileSync(new URL('app/src-tauri/android/native/NativeChatSheets.kt', root), 'utf8');
const chat = nativeSource();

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

test('questionCard 有统一提交回调，不再每题点一下就提交', () => {
  const sig = sheets.slice(sheets.indexOf('fun questionCard('), sheets.indexOf('fun questionCard(') + 500);
  assert.match(sig, /onSubmit/, 'questionCard 必须收 onSubmit 批量提交回调');
  assert.doesNotMatch(sig, /onAnswer:/, '不再用单题 onAnswer 回调');
});

test('选项有选中态切换：单选互斥、多选累加', () => {
  const body = bodyOf(sheets, 'fun questionCard(');
  assert.match(body, /picked|selected/, '要有选中集合记录');
  assert.match(body, /isSelected|aria|setBackground|ForegroundColorSpan|palette\.(clay|paper)/,
    '选中项要有视觉反馈');
});

test('分步切换不清空已选，最后一步仍一次提交全部题目', () => {
  const body = bodyOf(sheets, 'fun questionCard(');
  assert.match(body, /var step/, '有当前步骤索引');
  assert.match(body, /picked/, '切换步骤不清空每题已选值');
  assert.match(body, /onSubmit\(/, '最后一步调用统一提交回调');
});

test('answerCard 一次提交全部题目答案', () => {
  const body = bodyOf(chat, 'private fun answerCard(');
  assert.match(body, /answers/, 'answer 体要有 answers 数组');
  assert.match(body, /for \(|forEach/, '要遍历所有题目生成 answer 项');
});
