// 最近一句用户消息改为顶栏第二行副标题。
// 浮窗提示卡及其 token/耗时统计已删除；三条用户消息路径仍经 addUser 更新。
import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

const chat = () => readNative('NativeChatView.kt');
const top = () => readNative('TopBarView.kt');

test('最近消息写入 shell.promptHint，不再建悬浮卡', () => {
  const src = chat();
  assert.match(src, /shell\.promptHint = text\.trim\(\)/, '写入顶栏副标题的数据源');
  assert.doesNotMatch(src, /lastPromptCard/, '悬浮卡已删除');
  assert.doesNotMatch(src, /noteLastPromptUsage/, '浮窗统计已删除');
});

test('顶栏第二行副标题用统计行字号', () => {
  const src = top();
  assert.match(src, /subtitle = Theme\.text\(activity, 10\.5f/, '副标题 10.5sp，与统计行同字号');
  assert.match(src, /subtitle\.text = promptHint/, '内容来自 promptHint');
  assert.match(src, /addView\(subtitle/, '副标题挂在标题组里');
});

test('三条用户消息路径都经 addUser 更新', () => {
  assert.match(chat(), /if \(updatePrompt\) setLastPrompt\(text\)/, 'addUser 写最近消息');
});

test('换会话与关页都清空副标题', () => {
  const src = chat();
  assert.ok((src.match(/setLastPrompt\(""\)/g) ?? []).length >= 2, '重置与关闭都清空');
});

test('浮窗四种统计字段已删除', () => {
  const src = nativeSource();
  for (const s of ['lastPromptTokenTotal', 'lastPromptInputTokens', 'lastPromptOutputTokens', 'lastPromptToolCount']) {
    assert.doesNotMatch(src, new RegExp(s), s + ' 不应再存在');
  }
});
