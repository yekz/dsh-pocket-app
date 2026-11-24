// 原生会话「最后一轮提示卡」守卫（先红）：最近一句用户消息悬浮在会话右上方，
// 默认两行省略，点卡片展开/收起全文；三条用户消息路径都经 addUser 更新，换会话清空。
// 本仓无 JVM，Kotlin 行为靠 MuMu 真机验证，这里钉结构不被改回「不显示」或压住输入。

import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

const chat = nativeSource();
const chatView = readNative('NativeChatView.kt');

/** 截出函数体：按花括号配对，抗住内部嵌套块。 */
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

test('提示卡挂在聊天页根容器右上角，不占消息区/输入区布局', () => {
  assert.match(chat, /lastPromptCard = LinearLayout\(/, '要建最后一轮提示卡');
  assert.match(chat, /addView\(lastPromptCard, FrameLayout\.LayoutParams\(/, '挂在 NativeChatView 根容器，不进 msgRoot');
  assert.match(chat, /Gravity\.TOP or Gravity\.END/, '悬浮在右上方');
  assert.doesNotMatch(chat, /msgRoot\.addView\(lastPromptCard/, '放进消息流会被滚走，不是悬浮');
});

test('默认最多两行省略，点击切换展开与收起全文', () => {
  assert.match(chat, /lastPromptText\.maxLines = 2/, '折叠态两行');
  assert.match(chat, /TextUtils\.TruncateAt\.END/, '超出省略号');
  assert.match(chat, /lastPromptCard\.setOnClickListener/, '整卡可点');
  const toggle = bodyOf(chat, 'private fun toggleLastPrompt(');
  assert.match(toggle, /lastPromptExpanded = !lastPromptExpanded/, '点击翻转展开态');
  assert.match(toggle, /lastPromptText\.maxLines = if \(lastPromptExpanded\) 0 else 2/,
    '展开用 0 取消行数限制，不用 MAX_VALUE（会和 ellipsize 一起多留空行）');
  assert.match(toggle, /lastPromptText\.ellipsize = if \(lastPromptExpanded\) null else TextUtils\.TruncateAt\.END/,
    '展开清省略、折叠恢复省略');
  assert.match(toggle, /lastPromptCard\.post \{ lastPromptCard\.requestLayout\(\) \}/,
    '展开后下一帧重测卡片高度，底部不留折叠态的空高');
});

test('三条用户消息路径都经 addUser 更新提示卡', () => {
  const addUser = bodyOf(chatView, 'private fun addUser(');
  assert.match(addUser, /setLastPrompt\(text, timeMs \?: System\.currentTimeMillis\(\)\)/,
    'addUser 是历史/实时/本地三条路径的汇聚点，在这里更新');
  assert.match(bodyOf(chatView, 'private fun renderHistory('), /buildHistoryTurn\(/, '历史回放走 addUser');
  assert.match(bodyOf(chatView, 'private fun handleUserMessage('), /addUser\(/, '实时帧走 addUser');
  assert.match(bodyOf(chatView, 'private fun send\('), /session\.addPending\(text/, '本地发送先入队，等帧确认再上屏');
});

test('上滑分页插更早消息时不覆盖最后一轮', () => {
  const build = bodyOf(chatView, 'private fun buildHistoryTurn(');
  assert.match(build, /updatePrompt = insertIndex < 0/, '首屏追加更新提示卡，上滑 prepend 不更新');
  const addUser = bodyOf(chatView, 'private fun addUser(');
  assert.match(addUser, /if \(updatePrompt\) setLastPrompt\(text, timeMs \?: System\.currentTimeMillis\(\)\)/,
    '开关真正门住写入，并把用户消息时间作为本轮耗时起点');
});

test('空文本隐藏提示卡，换会话与关页都清空', () => {
  const setter = bodyOf(chat, 'private fun setLastPrompt(');
  assert.match(setter, /if \(text\.isBlank\(\)\)/, '空文本走隐藏分支');
  assert.match(setter, /View\.GONE/, '空文本时整卡隐藏');
  assert.match(setter, /lastPromptCard\.visibility = View\.VISIBLE/, '有文本才显示');
  assert.match(bodyOf(chatView, 'private fun resetForSession('), /setLastPrompt\(""\)/, '换会话清掉上一会话的最后一轮');
  assert.match(bodyOf(chatView, 'fun close\('), /setLastPrompt\(""\)/, '关页也清掉');
});

test('提示卡默认不显示，展开态换句或换会话后复位', () => {
  assert.match(chat, /private var lastPromptExpanded = false/, '默认收起');
  const setter = bodyOf(chat, 'private fun setLastPrompt(');
  assert.match(setter, /lastPromptExpanded = false/, '换新句时回到折叠态');
  assert.match(chat, /lastPromptCard\.visibility = View\.GONE/, '初始 GONE');
});

// ---- 方向 C：本轮 token 与耗时 ----

test('提示卡左下指标行：等宽、左对齐，没有 usage 时不编造数字', () => {
  assert.match(chat, /lastPromptMetrics = Theme\.text\(activity, LAST_PROMPT_METRIC_SP, palette\.muted, Theme\.Face\.MONO\)/,
    '指标行用等宽字体，与四格读数同一口径');
  assert.match(chat, /lastPromptMetrics\.gravity = Gravity\.START/, '指标行靠左，不落在右下角');
  assert.match(chat, /addView\(lastPromptMetrics, LinearLayout\.LayoutParams\(/, '指标行作为卡片子视图');
  assert.doesNotMatch(chat, /msgRoot\.addView\(lastPromptMetrics/, '指标行不进消息流');
  assert.match(chat, /lastPromptMetrics\.visibility = View\.GONE/, '没有 usage 时整行隐藏');
});

test('展开态多出输入/输出/耗时/工具四格，默认收起', () => {
  assert.match(chat, /lastPromptDetail = Theme\.text\(activity, LAST_PROMPT_DETAIL_SP, palette\.ink2, Theme\.Face\.MONO\)/,
    '明细用单个等宽 TextView，不给每列留最小宽度，窄屏也不会竖排');
  assert.match(chat, /lastPromptDetail\.visibility = View\.GONE/, '默认不展开');
  assert.match(chat, /输入 \$\{compactTokenCount\(lastPromptInputTokens\)\}   输出/,
    '明细第一行是输入与输出');
  assert.match(chat, /耗时 \$\{formatTurnDuration\(elapsed\)\}   工具 \$lastPromptToolCount 次/,
    '明细第二行是耗时与工具');
  const toggle = bodyOf(chat, 'private fun toggleLastPrompt(');
  assert.match(toggle, /lastPromptDetail\.visibility = if \(lastPromptExpanded\) View\.VISIBLE else View\.GONE/,
    '点整卡同时切换全文与四格');
});

test('本轮 token 从 usage 累计，耗时按用户消息起算', () => {
  assert.match(chat, /private fun noteLastPromptUsage\(/, '取数入口');
  const note = bodyOf(chat, 'private fun noteLastPromptUsage(');
  assert.match(note, /inputTokens/, '读未缓存输入 token');
  assert.match(note, /cacheReadTokens/, '读缓存命中输入，避免少算');
  assert.match(note, /cacheWriteTokens/, '读缓存写入输入，避免少算');
  assert.match(note, /outputTokens/, '读输出 token');
  assert.match(note, /lastPromptTokenTotal \+= inputTotal \+ output/, '多 step 累加四项之和');
  assert.match(note, /lastPromptDetail\.text = SpannableString\(/, '四项读数写回明细');
  assert.match(note, /compactTokenCount\(lastPromptInputTokens\)/, '输入含缓存输入');
  assert.match(note, /lastPromptEndedAtMs/, '记下本轮最后一次 usage 的时间');
  assert.match(note, /lastPromptMetrics\.text = /, '写回指标行');
  assert.match(chat, /private fun compactTokenCount\(/, '千位缩写成 k');
  assert.match(chat, /private fun formatTurnDuration\(/, '耗时格式化为 s 或 m s');
});

test('实时帧与历史回放都喂取数，上滑旧消息不污染当前卡片', () => {
  const assistant = bodyOf(chat, 'private fun handleAssistant(');
  assert.match(assistant, /noteLastPromptUsage\(/, '实时 assistant/message 写入指标');
  const build = bodyOf(chatView, 'private fun buildHistoryTurn(');
  assert.match(build, /optJSONObject\("usage"\)/, '历史 assistant 轮带 usage');
  assert.match(build, /if \(insertIndex < 0\) noteLastPromptUsage\(/, '上滑 prepend 不更新卡片指标');
});

test('换新句与换会话都清空指标，展开态复位', () => {
  const setter = bodyOf(chat, 'private fun setLastPrompt(');
  assert.match(setter, /lastPromptTokenTotal = 0L/, 'token 归零');
  assert.match(setter, /lastPromptMetrics\.visibility = View\.GONE/, '指标行先隐藏，等 usage 再显示');
  assert.match(setter, /lastPromptDetail\.visibility = View\.GONE/, '四格收起');
  assert.match(setter, /lastPromptExpanded = false/, '展开态复位');
});
