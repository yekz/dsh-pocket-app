// 本轮总结 Top5：中文工具名 + 详情一行；点击弹窗复用会话工具调用渲染。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

const chat = () => readNative('NativeChatView.kt');

test('RoundTop 带出原始调用详情', () => {
  const models = readNative('Models.kt');
  assert.match(models, /val args: String = ""/, 'args 字段');
  assert.match(models, /val output: String = ""/, 'output 字段');
  assert.match(models, /val error: String = ""/, 'error 字段');
  assert.match(models, /val callId: String = ""/, 'callId 字段');
});

test('Top5 行显示中文名与工具详情摘要', () => {
  const src = chat();
  assert.match(src, /toolTitle\(item\.name\)/, '显示中文工具名');
  assert.match(src, /toolPreview\(item\.name, item\.args\)/, '详情一行复用 toolPreview');
});

test('点击 Top5 行弹窗显示工具详情', () => {
  const src = chat();
  assert.match(src, /showToolDetailDialog\(/, '有弹窗入口');
  assert.match(src, /renderToolInput\(/, '弹窗复用会话的输入渲染');
  assert.match(src, /renderToolOutput\(/, '弹窗复用会话的输出渲染');
});
