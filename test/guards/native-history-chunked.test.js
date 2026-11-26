// 历史分帧渲染（先红）：8 轮历史不能在一帧里全部 inflate，否则切会话当场顿一下。
// 真机现象：renderHistory 一次 removeAllViews + 循环 buildHistoryTurn，每轮 Markdown
// 同步解析建真 View，8 轮压在同一帧；必须拆到多帧，并挡住期间到达的实时帧。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const view = readNative('NativeChatView.kt');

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

test('renderHistory 分帧建轮，不在一帧里跑完整循环', () => {
  const body = bodyOf(view, 'private fun renderHistory(');
  assert.match(body, /post\s*[{ (]/, '要 post 下一块，给主线程留出绘制窗口');
  assert.match(body, /HISTORY_CHUNK_TURNS/, '每块轮数要是具名常量，便于真机调');
  assert.match(body, /buildHistoryTurn\(/, '每块仍走原建轮逻辑');
});

test('分帧渲染有代次门，切会话后旧块不再往下画', () => {
  const body = bodyOf(view, 'private fun renderHistory(');
  assert.match(body, /historyRenderGen/, '每轮渲染带代次');
  assert.match(body, /gen != historyRenderGen/, 'chunk 跑之前要验代次，旧会话的块立刻停');
  const reset = bodyOf(view, 'private fun resetForSession()');
  assert.match(reset, /historyRenderGen\s*\+=?\s*1|historyRenderGen\+\+/, '换会话要换代次，作废在途块');
});

test('历史渲染期间到达的实时帧先缓冲，画完再重放', () => {
  const onFrame = bodyOf(view, 'private fun onFrame(');
  assert.match(onFrame, /historyRendering/, 'onFrame 要看渲染标志');
  assert.match(onFrame, /pendingFrames\.add/, '渲染期间帧进缓冲');
  const body = bodyOf(view, 'private fun renderHistory(');
  assert.match(body, /pendingFrames/, '渲染结束要重放缓冲');
  assert.match(body, /historyRendering = false/, '画完清标志');
});

test('关页也要清缓冲与代次', () => {
  const close = bodyOf(view, 'fun close()');
  assert.match(close, /pendingFrames\.clear\(\)/, '关页清缓冲，重开的会话不吃上一会话的帧');
  assert.match(close, /historyRenderGen/, '关页换代次，作废在途块');
});

test('本地未落盘气泡在分帧画完后补回', () => {
  const body = bodyOf(view, 'private fun renderHistory(');
  assert.match(body, /session\.peekPending\(/, '快照只读不取走，帧去重还要用');
  assert.match(body, /historyUserCounts/, '按已落盘文本计数去重');
  assert.match(body, /p\.drawn/, '只补回已上屏快照，排队中的不上会话窗口');
  assert.match(body, /addUser\(/, '画完补回气泡');
});
