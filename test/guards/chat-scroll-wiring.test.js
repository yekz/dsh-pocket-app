import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const exists = (rel) => existsSync(new URL(`../../${rel}`, import.meta.url));
const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

// React 聊天页整段退役：滚动容器、上拉分页与首屏骨架一起删除。
// 原生会话页的滚动与分页由 Kotlin NativeChatView 负责，不再有 WebView 侧接线。
// 下面最后一条仍然钉住原生模式早退，防止 React 页被接回后抢画面。

test('聊天页与滚动逻辑文件已删除', () => {
  assert.equal(exists('app/src/chat.jsx'), false, 'chat.jsx 不应存在');
  assert.equal(exists('app/src/chat-scroll.js'), false, 'chat-scroll.js 不应存在');
  assert.equal(exists('app/src/history.js'), false, 'history.js 不应存在');
});

test('index.html 的 #chatRoot 挂载容器已删除', () => {
  const html = read('app/index.html');
  assert.doesNotMatch(html, /id="chatRoot"/, '不再有 React 聊天页挂载容器');
  assert.doesNotMatch(html, /chat-skeleton/, '骨架随容器一起删除');
});

test('style.css 的聊天骨架样式已删除', () => {
  assert.doesNotMatch(read('app/src/style.css'), /chat-skeleton/, '骨架样式不应残留');
});

test('native 模式不再预热/挂载 React chat.jsx（由 Kotlin NativeChatView 接管）', () => {
  const main = read('app/src/main.js');
  assert.doesNotMatch(main, /prewarmChat/, '不许再有原生模式空闲预热 React 的函数');
  assert.match(main, /viewModeStore\.get\(\) === 'native'/, 'openChatView 在挂 React 前原生模式早返回');
});
