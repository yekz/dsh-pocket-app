// 点开思考/工具行不再 fullScroll 跳底：流帧才自动滚，手动展开按被点行定位。
// 本仓无 JVM，Kotlin 行为靠 MuMu 真机验证；这里钉住「结构不被改回去」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const chat = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');

// 按起始标记截取到第一处匹配缩进的右花括号，适配 lambda 与函数两种体。
const bodyFrom = (startMarker, closeRe) => {
  const i = chat.indexOf(startMarker);
  if (i < 0) return '';
  const rest = chat.slice(i);
  const m = closeRe.exec(rest);
  return m ? rest.slice(0, m.index) : rest;
};

test('flushLiveTurn 不再自己 scrollDown，滚动交给调用方', () => {
  const body = bodyFrom('private fun flushLiveTurn()', /\n  \}/);
  assert.ok(body, '找到 flushLiveTurn');
  assert.doesNotMatch(body, /scrollDown\(\)/, '手动展开会经 materialize→flushNow→flushLiveTurn 跳底，故这里不得滚动');
});

test('流帧 flushTick 落盘后保留自动滚到底', () => {
  const tick = bodyFrom('private val flushTick = Runnable', /\n  \}/);
  assert.match(tick, /flushLiveTurn\(\)/, 'flushTick 落盘');
  assert.match(tick, /scrollDown\(\)/, '流帧路径仍自动滚到底');
});

test('rowView 点击展开详情只定位被点行，不 fullScroll 跳底', () => {
  const click = bodyFrom('rowView.setOnClickListener', /\n    \}/);
  assert.ok(click, '找到点击回调');
  assert.doesNotMatch(click, /scrollDown\(\)/, '点击行不得触发 fullScroll');
  assert.match(click, /revealRow/, '点击行改为定位被点行');
});

test('revealRow 用 scrollTo/smoothScrollTo 定位，不用 fullScroll(FOCUS_DOWN)', () => {
  const body = bodyFrom('private fun revealRow(', /\n  \}/);
  assert.ok(body, '找到 revealRow');
  assert.match(body, /scrollTo|smoothScrollTo/, '按坐标定位被点行');
  assert.doesNotMatch(body, /fullScroll/, '不得跳到整屏底部');
});
