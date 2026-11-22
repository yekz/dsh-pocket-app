import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

// 原生聊天页的诊断日志：release WebView 吞 console，进页卡住/回退时必须靠
// PocketUI.logWrite 把入口参数、invoke/Channel 类型、挂载错误写到 Rust 日志页。
// 这是「状态回显」能力的一部分——用户点了没反应要能看出卡在哪一层。

test('openChatView 入口上报 server/session 与 invoke/Channel 类型', () => {
  const main = read('app/src/main.js');
  // 上限按函数体实际长度留足余量，以顶格 `}` 为函数结束标志。写死太短会在
  // openChatView 变长后匹配不到，两个断言一起假失败（PITFALLS §5.38 同类坑）。
  const block = main.match(/async function openChatView[\s\S]{0,4000}?\n}/);
  assert.ok(block, '要找得到 openChatView');
  assert.match(block[0], /PocketUI\?\.logWrite\?\./, '入口要经桥上报');
  assert.match(block[0], /invoke=\$\{typeof window\.__TAURI__\?\.core\?\.invoke\}/,
    '要上报 invoke 类型，区分「桥没注入」');
  assert.match(block[0], /Channel=\$\{typeof window\.__TAURI__\?\.core\?\.Channel\}/,
    '要上报 Channel 类型');
});

test('openChatView 挂载失败把错误内容上报到日志页，不再只 console.error', () => {
  const main = read('app/src/main.js');
  // 上限按函数体实际长度留足余量，以顶格 `}` 为函数结束标志。写死太短会在
  // openChatView 变长后匹配不到，两个断言一起假失败（PITFALLS §5.38 同类坑）。
  const block = main.match(/async function openChatView[\s\S]{0,4000}?\n}/);
  assert.match(block[0], /report\('error'/, 'catch 要用 error 级上报');
  assert.match(block[0], /原生聊天加载失败/, '要带错误上下文');
  assert.match(block[0], /err\?\.message \?\? err/, '要上报真实错误信息，不吞');
});

test('mountChat 上报进入与 render 两个节点', () => {
  const chat = read('app/src/chat.jsx');
  assert.match(chat, /mountChat 进入/, '进入节点要上报');
  assert.match(chat, /准备 root\.render/, 'render 节点要上报');
  const hits = chat.match(/PocketUI\?\.logWrite\?\./g) ?? [];
  assert.ok(hits.length >= 2, '至少两处日志上报点');
});

// 诊断代码清理后残留过 ref={diagRef} 但定义已删：无卡时提前 return 不触发，
// 一旦后端有卡，渲染到该 ref 抛 ReferenceError，React 整树卸载 → 提问卡页白屏。
// 守卫：JSX 里每个 ref={x} 必有 const x = useRef(...) 定义。
test('chat.jsx 的 JSX ref 必须都有 useRef 定义', () => {
  const chat = read('app/src/chat.jsx');
  const refs = [...chat.matchAll(/ref=\{(\w+)\}/g)].map((m) => m[1]);
  // v2 重构后 rootRef 走 props 传值，JSX 上可以一个 ref={} 都没有——0 个同样安全。
  // 实质约束不变：只要出现 ref={x}，就必须有对应的 useRef 定义。
  for (const name of refs) {
    assert.match(chat, new RegExp(`const\\s+${name}\\s*=\\s*useRef\\(`),
      `ref={${name}} 必须有对应的 useRef 定义，否则有卡时白屏`);
  }
});
