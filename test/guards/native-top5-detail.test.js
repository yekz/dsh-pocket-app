// 本轮总结 Top5：中文工具名 + 详情一行；点击弹窗复用会话工具调用渲染。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

const chat = () => readNative('NativeChatView.kt');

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

test('工具详情弹窗使用主题卡片、自定义页眉与输入输出分区', () => {
  const fn = bodyOf(chat(), 'private fun showToolDetailDialog(');
  assert.match(fn, /DialogStyle\.card\(activity\)/, '卡片复用主题圆角与内边距');
  assert.match(fn, /text = "工具调用详情"/, '自定义页眉标题');
  assert.match(fn, /contentDescription = "关闭"/, '关闭按钮有无障碍标签');
  assert.match(fn, /section\("输入"/, '输入分区标题');
  assert.match(fn, /section\("输出"/, '输出分区标题');
  assert.match(fn, /background = Theme\.rounded\(palette\.inset, Theme\.dp\(activity, 8f\)\.toFloat\(\)\)/, '代码块使用主题次级表面');
  assert.match(fn, /setTextIsSelectable\(true\)/, '长内容可选中复制');
  assert.match(fn, /setBackgroundDrawableResource\(android\.R\.color\.transparent\)/, '清掉系统白底');
  assert.match(fn, /setDimAmount\(0\.55f\)/, '弹窗后方压暗');
  assert.match(fn, /0\.92f/, '屏宽留出两侧安全边距');
  assert.match(fn, /0\.78f/, '高度封顶，长内容在弹窗内滚动');
  assert.doesNotMatch(fn, /setTitle\(/, '不再依赖系统标题栏');
});
