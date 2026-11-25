// 原生聊天页「模型面板 badge + 会话当前抬头」守卫。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readNative } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const chatView = readNative('NativeChatView.kt');
const panel = readFileSync(new URL('app/src-tauri/android/native/NativeInlinePanel.kt', root), 'utf8');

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

test('PanelConfig 带抬头文案，inline panel 渲染抬头', () => {
  assert.match(panel, /class PanelConfig[\s\S]{0,200}?header:\s*String\?/, 'PanelConfig 支持可选抬头');
  assert.match(panel, /header/, 'buildCard 渲染抬头文本');
});

test('所有 PanelConfig 调用用命名 groups 参数，避免 header 插入后错位', () => {
  // PanelConfig 增加了 header 参数，位置参数会把 groups 错喂给 searchHint，Kotlin 编译期才报。
  // 这里钉住每处调用都写 groups =，让守卫在编译前就抓住。
  // 括号配对截取：调用里含 if (...) 这类内嵌括号，正则会提前截断。
  const calls = [];
  let from = 0;
  while (true) {
    const at = chatView.indexOf('PanelConfig(', from);
    if (at < 0) break;
    const open = at + 'PanelConfig'.length;
    let depth = 0;
    let end = open;
    for (; end < chatView.length; end += 1) {
      if (chatView[end] === '(') depth += 1;
      else if (chatView[end] === ')' && --depth === 0) { end += 1; break; }
    }
    calls.push(chatView.slice(at, end));
    from = end;
  }
  assert.ok(calls.length > 0, '聊天页应至少有一处 PanelConfig 调用');
  for (const call of calls) assert.match(call, /groups\s*=/, 'PanelConfig 调用必须写 groups =：' + call);
});

test('模型面板不画当前模型抬头，搜索与快捷词保留', () => {
  const header = bodyOf(chatView, 'private fun showModelPanel(');
  assert.doesNotMatch(header, /当前会话使用/, '顶上的当前模型行已去掉');
  assert.doesNotMatch(header, /header\s*=/, '面板不再传 header');
  assert.match(header, /searchHint = "搜索模型"/, '搜索框保留');
  assert.match(header, /quickSearches/, '快捷词保留');
  assert.match(header, /quickSearches\s*=\s*listOf\([^\n]*"hy4"/, '快捷词含 hy4');
  const body = bodyOf(chatView, 'private fun openModelSheet(');
  assert.match(body, /showModelPanel/, 'openModelSheet 经 showModelPanel 显示面板');
});

test('buildModelGroups 按宿主字段透传 badge，缺失不显示', () => {
  const body = bodyOf(chatView, 'private fun buildModelGroups(');
  assert.match(body, /badge/, '模型行填 badge');
  assert.match(body, /optString|getString/, '从宿主原始 JSON 读倍率字段');
  // 缺失倍率时不能硬塞空 badge，设计稿要求「缺失不显示」。
  assert.match(body, /if \(.*badge.*isNotEmpty|badge\.ifEmpty|takeIf/, '空 badge 不渲染');
});
