// 四个流式渲染缺陷的结构守卫：工具卡按 callId 分行、展开态物化历史、生成中图标、实时计时。
// 本仓无 JVM，Kotlin 行为靠 MuMu 真机验证；这里钉住「结构不被改回去」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (p) => {
  try { return readFileSync(new URL(p, root), 'utf8'); } catch { return ''; }
};

const chat = read('app/src-tauri/android/native/NativeChatView.kt');
const glyphs = read('app/src-tauri/android/native/Glyphs.kt');

const bodyOf = (source, signature) => {
  const start = source.indexOf(signature);
  if (start < 0) return '';
  const end = source.indexOf('\n  }', start);
  return end < 0 ? source.slice(start) : source.slice(start, end);
};

test('工具卡按 callId 分行，block-end 不再清空工具行', () => {
  // 实测：一条消息可有几个 tool-call-delta，每个带唯一 chunk.id（= tool/call.callId）。
  // 旧实现 finishBlocks 把 toolRow 清空，后续工具结果全挤进上一个折叠容器 → 只看到第一张。
  const turnBody = chat.slice(chat.indexOf('private inner class Turn'), chat.indexOf('private var liveTurn'));
  assert.match(turnBody, /toolRows = LinkedHashMap/, '一轮内按 callId 存多张工具卡');
  const chunk = bodyOf(chat, 'private fun handleChunkData(');
  assert.match(chunk, /chunk\.optString\("id"\)/, '按 chunk.id 追踪工具调用');
  assert.match(chunk, /ensureTool\(turn, callId\)/, '工具行按 callId 建');
  const blocks = bodyOf(chat, 'private fun finishBlocks(');
  assert.doesNotMatch(blocks, /toolRow = null/, 'block-end 不得清空 toolRow');
  assert.doesNotMatch(blocks, /toolArgs\.setLength\(0\)/, 'block-end 不得清空参数');
});

test('turn/end 和 step/start 开启新轮，不再复用已折叠容器', () => {
  // finishTurn 旧实现不清 liveTurn，currentTurn() 复用它，新行建在 rowsBox GONE 的容器里看不见。
  const finish = bodyOf(chat, 'private fun finishTurn(');
  assert.match(finish, /liveTurn = null/, '结束一轮后清空 liveTurn');
  const onFrame = bodyOf(chat, 'private fun onFrame(');
  assert.match(onFrame, /"step\/start"[\s\S]{0,160}?newTurn\(\)/, '新 step 要开新轮');
});

test('展开历史轮次时先物化再显示，物化后落盘在途渲染', () => {
  const setFold = bodyOf(chat, 'private fun setFold(');
  const openAt = setFold.indexOf('"open" ->');
  const open = setFold.slice(openAt, openAt + 200);
  assert.match(open, /materialize\(turn\)/, '展开时物化');
  assert.match(open, /rowsBox\.visibility = View\.VISIBLE/, '展开时活动区可见');
  const materialize = bodyOf(chat, 'private fun materialize(');
  assert.match(materialize, /flushNow\(\)/, '物化后落盘，避免空行');
});

test('生成中图标是旋转 spinner，外部会话也置 busy', () => {
  assert.match(glyphs, /class Spinner/, '要有旋转 spinner 图标');
  assert.doesNotMatch(glyphs, /class Stop[\s\S]{0,120}?fill = true/, '不再用实心方块当停止图标');
  const busy = bodyOf(chat, 'private fun setBusy(');
  assert.match(busy, /updateSendButton/, 'busy 态经按钮刷新切图标');
  const btn = bodyOf(chat, 'private fun updateSendButton(');
  assert.match(btn, /stopIcon/, 'busy 且输入为空时显示停止图标');
  assert.match(btn, /busy && !composing|composing/, '进行中输入内容时改为发送（插话）');
  // 外部会话没有 send() 这一步：收到实时 chunk 就说明会话在跑。
  const chunks = bodyOf(chat, 'private fun handleChunkData(');
  assert.match(chunks, /setBusy\(true\)/, '外部会话的流式帧也要置 busy');
});

test('深度求索中显示实时计时', () => {
  const live = bodyOf(chat, 'private fun live(');
  assert.match(live, /liveText/, '进行中文案在 liveText');
  const elapsed = bodyOf(chat, 'private fun liveElapsed(');
  assert.match(elapsed, /System\.currentTimeMillis\(\)/, '计时用当前时间');
  assert.match(live, /liveElapsed\(turn\)/, '进行中文案带耗时');
});
