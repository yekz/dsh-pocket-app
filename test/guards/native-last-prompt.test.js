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
  assert.match(toggle, /if \(lastPromptExpanded\) 2 else Integer\.MAX_VALUE|if \(lastPromptExpanded\) Integer\.MAX_VALUE else 2/,
    '两行与全文互换');
});

test('三条用户消息路径都经 addUser 更新提示卡', () => {
  const addUser = bodyOf(chatView, 'private fun addUser(');
  assert.match(addUser, /setLastPrompt\(text\)/, 'addUser 是历史/实时/本地三条路径的汇聚点，在这里更新');
  assert.match(bodyOf(chatView, 'private fun renderHistory('), /buildHistoryTurn\(/, '历史回放走 addUser');
  assert.match(bodyOf(chatView, 'private fun handleUserMessage('), /addUser\(/, '实时帧走 addUser');
  assert.match(bodyOf(chatView, 'private fun send\('), /session\.addPending\(text/, '本地发送先入队，等帧确认再上屏');
});

test('上滑分页插更早消息时不覆盖最后一轮', () => {
  const build = bodyOf(chatView, 'private fun buildHistoryTurn(');
  assert.match(build, /updatePrompt = insertIndex < 0/, '首屏追加更新提示卡，上滑 prepend 不更新');
  const addUser = bodyOf(chatView, 'private fun addUser(');
  assert.match(addUser, /if \(updatePrompt\) setLastPrompt\(text\)/, '开关真正门住写入');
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
