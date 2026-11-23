// 原生聊天页流式节流守卫：逐帧重排会把主线程打满（真机 ANR 实测 7.6 s）。
// 本仓无 JVM，Kotlin 行为靠 MuMu 真机验证；这里钉住「不再逐帧重排」的结构。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readNative } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const read = (p) => {
  try { return readFileSync(new URL(p, root), 'utf8'); } catch { return ''; }
};

const chatView = readNative('NativeChatView.kt');
const streamClient = read('app/src-tauri/android/native/NativeStreamClient.kt');

/** 取一个 Kotlin 函数体：从签名行到下一个同缩进的 '  }'。 */
const bodyOf = (source, signature) => {
  const start = source.indexOf(signature);
  if (start < 0) return '';
  const end = source.indexOf('\n  }', start);
  return end < 0 ? source.slice(start) : source.slice(start, end);
};

test('正文渲染有具名节流间隔，不逐帧重排', () => {
  // 实测每秒 149–207 帧；每帧全量 Markdown 解析 + 重排，主线程被吃满。
  assert.match(chatView, /FLUSH_INTERVAL_MS = \d+L/, '节流间隔要有具名常量');
  assert.match(chatView, /private fun scheduleFlush\(\)/, '要有一个合并调度的入口');
  assert.match(chatView, /private fun flushLiveTurn\(\)/, '要有一个统一落盘的入口');
});

test('appendAnswer 只置脏标记，不再直接调 Markdown.render', () => {
  // 状态写入抽到 ChatRenderState，View 保留建行与调度。双边断言：View 验委派，状态层验置脏。
  const body = bodyOf(chatView, 'private fun appendAnswer(');
  const state = readNative('ChatRenderState.kt');
  assert.ok(body.length > 0, 'appendAnswer 必须存在');
  assert.doesNotMatch(body + state, /Markdown\.render/, 'appendAnswer 路径不许直接重排整段 Markdown');
  assert.match(body, /renderState\.appendAnswer\(/, 'View 把状态写入委派给 ChatRenderState');
  assert.match(bodyOf(state, 'fun appendAnswer('), /answerDirty = true/, '状态层只置脏标记');
  assert.match(body, /scheduleFlush\(\)/, 'appendAnswer 要排一次合并渲染');
});

test('思考与工具参数同样只置脏标记', () => {
  const state = readNative('ChatRenderState.kt');
  const thought = bodyOf(chatView, 'private fun appendThought(');
  assert.doesNotMatch(thought + state, /row\.body\?\.text =/, 'appendThought 路径不许逐帧写正文');
  assert.match(thought, /renderState\.appendThought\(/, 'View 委派思考状态写入');
  assert.match(bodyOf(state, 'fun appendThought('), /thoughtDirty = true/, '状态层只置脏标记');

  const tool = bodyOf(chatView, 'private fun refreshTool(');
  assert.doesNotMatch(tool + state, /ioIn\?\.text =/, 'refreshTool 路径不许逐帧写输入块');
  assert.match(tool, /renderState\.markToolDirty\(/, 'View 委派工具状态写入');
  assert.match(bodyOf(state, 'fun markToolDirty('), /toolDirty = true/, '状态层只置脏标记');
});

test('Markdown 只在合并落盘处解析一次', () => {
  // 渲染动作抽到 ChatTurnRenderer：flushLiveTurn 只判定脏标记，Markdown.render 在 renderer。
  const renderer = readNative('ChatTurnRenderer.kt');
  const thought = bodyOf(renderer, 'fun renderThought(');
  assert.match(thought, /Markdown\.render/, '落盘处才解析 Markdown');
  const calls = (chatView + renderer).match(/Markdown\.render\(/g) || [];
  // 只有实时思考的纯文本增量走 render()；历史思考、正文、块重渲染都走 renderInto。
  assert.equal(calls.length, 1, 'Markdown.render 只用于思考纯文本增量');
  // 正文与思考都走 renderInto → 块视觉完全一致
  assert.match(renderer, /Markdown\.renderInto\(/, '正文段用 renderInto 渲染表格');
  assert.match(thought, /Markdown\.renderInto\(activity, palette, container, full, thinking = true, onLink = onLink\)/,
    '块语法时思考与正文共用 renderInto');
  assert.match(thought, /appended\.append\(Markdown\.render\(activity, palette, delta, onLink\)\)/,
    '思考新增片段按 markdown 追加渲染');
  assert.match(thought, /Markdown\.hasBlock\(full\)/, '出现块语法时整段重渲染，span 卡片才画得全');
});

test('滚动请求合并：一帧最多排一次 fullScroll', () => {
  const body = bodyOf(chatView, 'private fun scrollDown(');
  assert.match(body, /scrollPending/, '滚动要有在途标记');
  assert.match(body, /if \(scrollPending\) return/, '在途时不再排新的滚动');
});

test('收束前立即落盘，折叠后不会留半截正文', () => {
  assert.match(chatView, /private fun flushNow\(\)/, '要有立即落盘的入口');
  const blocks = bodyOf(chatView, 'private fun finishBlocks(');
  assert.match(blocks, /flushNow\(\)/, '收束活动行前先落盘');
  const turn = bodyOf(chatView, 'private fun finishTurn(');
  assert.match(turn, /flushNow\(\)/, '结束本轮前先落盘');
});

test('换会话与关页要摘掉未执行的节流回调', () => {
  const reset = bodyOf(chatView, 'private fun resetForSession(');
  assert.match(reset, /removeCallbacks\(flushTick\)/, '换会话要摘掉在途节流');
  const closeBody = bodyOf(chatView, 'fun close()');
  assert.match(closeBody, /removeCallbacks\(flushTick\)/, '关页要摘掉在途节流');
});

test('流式诊断日志已清除，不再每帧打日志', () => {
  // 每帧一条 Log.i 在 200 帧/秒时本身就是主线程负担。
  assert.doesNotMatch(streamClient, /sse: /, 'SSE 诊断日志要删');
  assert.doesNotMatch(streamClient, /frames \+= 1/, '逐帧计数器要删');
  assert.doesNotMatch(chatView, /"frame: type="/, '逐帧分派日志要删');
  assert.doesNotMatch(chatView, /"fold-click /, '折叠点击日志要删');
  assert.doesNotMatch(chatView, /"row-click /, '行点击日志要删');
  assert.doesNotMatch(chatView, /"send\(\) text="/, '发送诊断日志要删');
});
