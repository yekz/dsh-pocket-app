// 守卫：CopilotKit 与其能力协议的 React 聊天页整段退役（失败尝试，不保留替代页）。
// 原生聊天由 Kotlin NativeChatView 接管，网页模式留在远程整页。
// 这里钉住页面文件、框架依赖与全局挂载点都已删除，避免被无人接回。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const exists = (rel) => existsSync(new URL(`../../${rel}`, import.meta.url));
const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

const DELETED_PAGE_FILES = [
  'app/src/chat.jsx',
  'app/src/capabilities.js',
  'app/src/history.js',
  'app/src/run-status.js',
  'app/src/attachment-fetch.js',
  'app/src/chat-scroll.js',
  'app/src/history-cache.js',
  'app/src/history-agent.js',
  'app/src/ipc-fetch.js',
];

test('React 聊天页文件已删除', () => {
  for (const file of DELETED_PAGE_FILES) {
    assert.equal(exists(file), false, `${file} 不应存在`);
  }
});

test('CopilotKit 与能力协议的 npm 依赖已删除', () => {
  const pkg = read('app/package.json');
  assert.doesNotMatch(pkg, /copilotkit|@ag-ui/, 'app/package.json 不得再有聊天框架依赖');
});

test('主进程不再挂载 React 聊天页', () => {
  const main = read('app/src/main.js');
  assert.doesNotMatch(main, /import\(['"]\.\/chat\.jsx['"]\)/, 'main.js 不得再动态 import chat.jsx');
  assert.doesNotMatch(main, /chatUnmount/, 'main.js 不得再维护聊天页卸载引用');
  assert.doesNotMatch(main, /mountChat/, 'main.js 不得再调 mountChat');
});
