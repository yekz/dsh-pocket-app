// 实时编辑工具的结果也要渲染 diff：从 args 的 old_string/new_string 生成。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource } from '../helpers/native-source.js';

test('实时 tool/result 缺 diff 时从 args 生成', () => {
  const src = nativeSource();
  assert.match(src, /private fun diffFromArgs\(/, '有从参数生成 diff 的入口');
  assert.match(src, /old_string[\s\S]{0,200}?new_string/, '识别 edit 参数');
});

test('handleToolResult 用生成的 diff 兜底', () => {
  const src = nativeSource();
  const body = src.slice(src.indexOf('private fun handleToolResult('), src.indexOf('private fun ', src.indexOf('private fun handleToolResult(') + 10));
  assert.match(body, /diffFromArgs\(/, '结果处理里调 diff 生成');
  assert.match(body, /diff\.ifEmpty|diff\.isEmpty/, '只在缺 diff 时兜底');
});
