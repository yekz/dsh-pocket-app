// 原生实时上下文注入：历史与实时两条路径都按 source.kind 逐条显示。
// Kotlin 无 JVM 单测，守卫钉住分派与标签规则，真机由发版目视清单覆盖。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readNative } from '../helpers/native-source.js';

const chatView = readNative('NativeChatView.kt');

test('实时 user/message 把所有非 user 来源交给上下文注入行', () => {
  const start = chatView.indexOf('private fun handleUserMessage(');
  assert.notEqual(start, -1, '找不到 handleUserMessage');
  const open = chatView.indexOf('{', start);
  let depth = 0;
  let end = -1;
  for (let i = open; i < chatView.length; i += 1) {
    if (chatView[i] === '{') depth += 1;
    else if (chatView[i] === '}') {
      depth -= 1;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  assert.notEqual(end, -1, 'handleUserMessage 函数没有闭合');
  const body = chatView.slice(open, end);
  assert.match(body, /kind != "user"[\s\S]*addContextInjection\(/, '非 user 来源一律画上下文行');
  assert.doesNotMatch(body, /kind == "runtime-context"/, '不能再只放行 runtime-context');
});

test('上下文注入标题取 source.kind，展开保留完整 sections', () => {
  const start = chatView.indexOf('private fun addContextInjection(');
  assert.notEqual(start, -1, '找不到 addContextInjection');
  const open = chatView.indexOf('{', start);
  let depth = 0;
  let end = -1;
  for (let i = open; i < chatView.length; i += 1) {
    if (chatView[i] === '{') depth += 1;
    else if (chatView[i] === '}') {
      depth -= 1;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  assert.notEqual(end, -1, 'addContextInjection 函数没有闭合');
  const body = chatView.slice(open, end);
  assert.match(body, /kind\.ifEmpty \{ "上下文注入" \}/, '标题用 source.kind，未知来源再兜底');
  assert.match(body, /for \(i in 0 until sections\.length\(\)\)/, '展开内容遍历全部 sections');
  assert.match(body, /textOfContent\(it\)/, '没有 sections 的来源仍显示模型可见正文');
  assert.doesNotMatch(body, /firstName\.ifEmpty/, '不能再用首个 section 名当标题');
});
