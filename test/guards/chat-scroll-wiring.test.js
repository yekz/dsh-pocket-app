import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const chat = readFileSync(new URL('../../app/src/chat.jsx', import.meta.url), 'utf8');
const html = readFileSync(new URL('../../app/index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../app/src/style.css', import.meta.url), 'utf8');

// 贴底 + 上拉分页 + 首屏提速的接线守卫。纯逻辑已在 chat-scroll.test.js 测过，
// 这里只钉住 chat.jsx / index.html / style.css 确实接了线，防止合并时被回滚。

test('chat.jsx 用 chat-scroll 的 scrollToBottom/attachScroll/mergeOlderMessages', () => {
  assert.match(chat, /from '\.\/chat-scroll\.js'/, '要引入滚动控制纯逻辑');
  assert.match(chat, /scrollToBottom\(/, '首次历史注入后要强制贴底');
  assert.match(chat, /attachScroll\(/, '要挂上拉加载监听');
  assert.match(chat, /mergeOlderMessages\(/, '更早一页要 prepend 合并');
});

test('chat.jsx 上拉加载用 beforeSeq 游标并显式传 maxMessages', () => {
  assert.match(chat, /beforeSeq:/, '请求体要带 beforeSeq 游标');
  assert.match(chat, /maxMessages:/, '首屏与上拉都要显式 maxMessages');
});

test('chat.jsx 用 parseHistoryPage 拿分页元数据，不再只用 parseMessagesSnapshot', () => {
  assert.match(chat, /parseHistoryPage/, '要解析 hasMore/oldestSeq');
});

test('index.html 的 #chatRoot 内有静态骨架，消除动态 import 期间的白屏', () => {
  const block = html.match(/<div id="chatRoot"[^>]*>[\s\S]*?<\/div>/);
  assert.ok(block, '要找得到 #chatRoot');
  assert.match(block[0], /chat-skeleton/, '首屏骨架写在 HTML 里，不等 CopilotKit CSS');
});

test('style.css 定义了骨架样式，chat.jsx 挂载前移除骨架', () => {
  assert.match(css, /chat-skeleton/, '首屏 CSS 要给骨架样式');
  assert.match(chat, /chat-skeleton/, 'chat.jsx 要在 root.render 前移除骨架');
});

test('native 模式空闲预热 import(chat.jsx)，减少点会话时的解析等待', () => {
  const main = readFileSync(new URL('../../app/src/main.js', import.meta.url), 'utf8');
  assert.match(main, /requestIdleCallback/, '要用空闲回调预热');
  assert.match(main, /import\('\.\/chat\.jsx'\)/, '预热的就是聊天大包');
});
