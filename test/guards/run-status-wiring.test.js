import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const exists = (rel) => existsSync(new URL(`../../${rel}`, import.meta.url));
const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

// 运行状态回显随 React 聊天页整段退役。原生运行状态由 Kotlin 侧渲染，
// 状态机纯逻辑与页面接线都已删除；下面钉住文件与样式不残留。

test('运行状态页文件已删除', () => {
  assert.equal(exists('app/src/chat.jsx'), false, 'chat.jsx 不应存在');
  assert.equal(exists('app/src/run-status.js'), false, 'run-status.js 不应存在');
});

test('style.css 的错误条样式已删除', () => {
  assert.doesNotMatch(read('app/src/style.css'), /\.chat-run-error/, 'chat-run-error 样式不应残留');
});
