import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const exists = (rel) => existsSync(new URL(`../../${rel}`, import.meta.url));

// 原生会话入口的诊断日志仍要保留：release WebView 吞 console，点会话卡住时
// 必须靠 PocketUI.logWrite 把入口参数与真实错误写到 Rust 日志页。
// React 聊天页的挂载诊断随页面整段删除。

test('openChatView 入口上报 server/session 与 invoke/Channel 类型', () => {
  const main = read('app/src/main.js');
  // 上限按函数体实际长度留足余量，以顶格 `}` 为函数结束标志。写死太短会在
  // openChatView 变长后匹配不到，两个断言一起假失败（PITFALLS §5.38 同类坑）。
  const block = main.match(/async function openChatView[\s\S]{0,4000}?\n}/);
  assert.ok(block, '要找得到 openChatView');
  assert.match(block[0], /PocketUI\?\.logWrite\?\.|report\('info'/ , '入口要经桥上报');
  assert.match(block[0], /invoke=\$\{typeof window\.__TAURI__\?\.core\?\.invoke\}/,
    '要上报 invoke 类型，区分「桥没注入」');
  assert.match(block[0], /Channel=\$\{typeof window\.__TAURI__\?\.core\?\.Channel\}/,
    '要上报 Channel 类型');
});

test('openChatView 异常仍上报到日志页，不吞真实错误', () => {
  const main = read('app/src/main.js');
  const block = main.match(/async function openChatView[\s\S]{0,4000}?\n}/);
  assert.match(block[0], /report\('error'/, 'catch 要用 error 级上报');
  assert.match(block[0], /原生聊天加载失败/, '要带错误上下文');
  assert.match(block[0], /err\?\.message \?\? err/, '要上报真实错误信息，不吞');
});

test('React 聊天页的挂载诊断随页面删除', () => {
  assert.equal(exists('app/src/chat.jsx'), false, 'chat.jsx 不应存在');
  const main = read('app/src/main.js');
  assert.doesNotMatch(main, /mountChat/, '不得再调 mountChat');
  assert.doesNotMatch(main, /import\(['"]\.\/chat\.jsx['"]\)/, '不得再动态 import chat.jsx');
});
