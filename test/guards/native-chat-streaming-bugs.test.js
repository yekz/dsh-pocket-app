// 四个流式渲染缺陷的结构守卫：工具卡按 callId 分行、展开态物化历史、生成中图标、实时计时。
// 本仓无 JVM，Kotlin 行为靠 MuMu 真机验证；这里钉住「结构不被改回去」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource, readNative } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const read = (p) => {
  try { return readFileSync(new URL(p, root), 'utf8'); } catch { return ''; }
};

const chat = nativeSource();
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
  // Turn 已抽到 ChatTurnModel.kt，按全量源码断言字段仍在 Turn 上。
  assert.match(chat, /toolRows = LinkedHashMap/, '一轮内按 callId 存多张工具卡');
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
  // 轮次持有权移到 ChatRenderState，finishTurn 清 liveId 而非写 View 字段。
  assert.match(finish, /renderState\.setLiveId\(null\)/, '结束一轮后清空活动轮次 id');
  // step/start 的 type 路由抽到控制器，View 按 FrameEvent.StepStart 开新轮。双边断言。
  const ctrl = read('app/src-tauri/android/native/ChatSessionController.kt');
  assert.match(ctrl, /"step\/start"\s*->\s*FrameEvent\.StepStart/, '控制器识别 step/start');
  const onFrame = bodyOf(chat, 'private fun onFrame(');
  assert.match(onFrame, /FrameEvent\.StepStart\s*->\s*newTurn\(step = true\)/, '新 step 要开新轮');
});

test('历史折叠组点击才建行，落盘在途渲染', () => {
  const group = bodyOf(chat, 'private fun addCollapsibleGroup(');
  assert.match(group, /setOnClickListener/, '折叠组点击展开');
  assert.match(group, /buildActivityRows\(/, '展开时才建活动行');
  const flush = bodyOf(chat, 'private fun flushNow()');
  assert.match(flush, /flushLiveTurn\(\)/, '落盘在途渲染');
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
  // 进行中文案与计时已从消息区 liveText 挪到顶栏绿点与统计行：
  // markLive 打点，liveTick 每 100ms 刷新，renderMeta 把耗时写进 composerMeta。
  const live = bodyOf(chat, 'private fun markLive(');
  assert.ok(live, '进行中状态要有 markLive 入口');
  assert.match(live, /liveElapsed\(turn\)/, '进行中标记带耗时');
  assert.match(live, /shell\.chatElapsed\s*=/, '耗时写进顶栏与统计栏共享的投影');
  const elapsed = bodyOf(chat, 'private fun liveElapsed(');
  assert.match(elapsed, /System\.currentTimeMillis\(\)/, '计时用当前时间');
  const tick = bodyOf(chat, 'private val liveTick');
  assert.match(tick, /shell\.chatElapsed\s*=\s*liveElapsed\(t\)/, '每拍重算耗时，不是只打一次点');
  assert.match(tick, /postDelayed\(liveTick, 100L\)/, '100ms 一拍保持实时');
  // 底栏统计行与总结条左上角都调 elapsedText()：只留一份现算口径，两处不会再各报一个时长。
  // 时长只在总结条左上角显示：统计行不再拼它，但仍要在每次重画时算一次。
  const meta = bodyOf(chat, 'private fun renderMeta(');
  assert.match(meta, /elapsedText\(\)/, '统计行重画时同步算一次时长给总结条');
  assert.doesNotMatch(meta, /parts\.add\(elapsed\)/, '统计行不再重复显示时长');
  const unified = bodyOf(chat, 'private fun elapsedText(');
  assert.ok(unified, '耗时要有一个统一入口');
  // 起点必须与左侧栏「进行中」行同一份口径：会话最后一次提问，不是本页打开的时刻。
  assert.match(unified, /sessionElapsedText\(row, System\.currentTimeMillis\(\)\)/,
    '进行时长与抽屉共用 sessionElapsedText');
  const drawer = readNative('DrawerView.kt');
  assert.match(drawer, /internal fun sessionElapsedText\(/, '口径的唯一实现放在 DrawerView');
  // 起点优先本轮 turn/start（与网页端同一口径），没观测到这一轮才回退 promptAt。
  assert.match(drawer, /session\.turnAt > 0 -> session\.turnAt/, '起点优先本轮开始时刻');
  assert.match(drawer, /session\.promptAt > 0 -> session\.promptAt/, '观测不到回合才回退 promptAt');
  assert.match(bodyOf(chat, 'private fun updateSummaryElapsed('), /elapsedText\(\)/,
    '总结条左上角读同一个函数');
});
