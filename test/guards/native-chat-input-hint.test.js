import test from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

test('原生输入框不写默认占位文字', () => {
  const view = readNative('NativeChatView.kt');
  assert.doesNotMatch(view, /setHint\s*\(\s*"发消息或创建任务"/, '输入框不再写默认文字');
  assert.doesNotMatch(view, /setHintTextColor\s*\(/, '没有占位文字时，占位文字颜色设置一并删除');
});
