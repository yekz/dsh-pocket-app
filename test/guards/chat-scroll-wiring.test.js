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

test('chat.jsx 贴底与上拉监听用同一条轮询，避免长消息渲染慢时漏挂监听', () => {
  // 历史是 connectAgent 里 setMessages 注入的，onMessagesChanged 是异步微任务，
  // useEffect 订阅时首次事件可能已 flush。必须直接轮询 DOM。
  // 贴底和上拉监听必须同一条轮询：原来拆成 90 帧挂监听 + 120 帧贴底，长消息
  // 渲染慢时挂监听那条约 1.5s 就放弃，消息还没画出来 → 上拉监听永远没挂上。
  const loop = chat.match(/const loop = \(\) => \{[\s\S]*?requestAnimationFrame\(loop\)/);
  assert.ok(loop, '要有统一的轮询函数');
  assert.match(loop[0], /findScrollEl\(/, '要找到滚动容器');
  assert.match(loop[0], /attachScroll\(/, '同一条轮询里挂上拉监听');
  assert.match(loop[0], /scrollToBottom\(/, '同一条轮询里贴底');
  assert.match(loop[0], /copilot-scroll-content/, '要等内容节点真渲染出消息再贴底');
  assert.match(loop[0], /240/, '轮询上限要覆盖超长消息（≥240 帧）');
  assert.doesNotMatch(chat, /tries > 90/, '不许再有 90 帧就放弃的短轮询');
});

test('attachScroll 用轮询 scrollTop，不依赖 WebView 里不可靠的 scroll 事件', () => {
  // 真机 MuMu WebView + CopilotKit：视觉能滚、贴底 scrollTo 生效，但
  // onscroll / 捕获阶段 scroll 监听一次都不触发。唯一稳的信号是直接读 scrollTop。
  const scrolljs = readFileSync(new URL('../../app/src/chat-scroll.js', import.meta.url), 'utf8');
  assert.match(scrolljs, /setTimer\(tick, intervalMs\)/, '要用定时器轮询');
  assert.match(scrolljs, /setInterval\(fn, ms\)/, '定时器底层用 setInterval');
  assert.match(scrolljs, /clearTimer\(timer\)/, 'detach 要清掉定时器');
  assert.match(scrolljs, /findScrollEl\(root\)/, '每轮重新找滚动容器（节点会被重建）');
  assert.match(scrolljs, /el\.scrollTop/, '直接读 scrollTop，不靠事件');
  assert.doesNotMatch(scrolljs, /addEventListener\(['"]scroll['"]/, '不许再依赖 scroll 事件');
  assert.doesNotMatch(scrolljs, /\.onscroll\s*=/, '不许再挂 onscroll');
  // chat.jsx 调用处必须传 root，而不是 findScrollEl 找到的 el
  const call = chat.match(/detach = attachScroll\([\s\S]*?\}\);/);
  assert.ok(call, '要找得到 attachScroll 调用');
  assert.match(call[0], /attachScroll\(root,/, '传稳定的 root，不传会被重建的 el');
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

test('native 模式不再预热/挂载 React chat.jsx（由 Kotlin NativeChatView 接管）', () => {
  const main = readFileSync(new URL('../../app/src/main.js', import.meta.url), 'utf8');
  // 原生模式聊天页由 Kotlin NativeChatView 渲染，预热 React 大包只会白耗解析时间。
  assert.doesNotMatch(main, /prewarmChat/, '不许再有原生模式空闲预热 React 的函数');
  const open = main.slice(main.indexOf('async function openChatView'), main.indexOf("import('./chat.jsx')"));
  assert.match(open, /viewModeStore\.get\(\) === 'native'/, 'openChatView 在挂 React 前原生模式早返回');
});
