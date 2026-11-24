// 守卫：网页模式「本轮总结卡片」属于退役的 React 聊天页，整段删除。
// 路径白名单强度由 test/guards/round-summary-rust-whitelist.test.js 继续钉住，
// 这里只确认页面、桥与卡片样式不残留。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const exists = (rel) => existsSync(new URL(`../../${rel}`, import.meta.url));
const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

test('总结卡片的页面与 fetch 桥文件已删除', () => {
  assert.equal(exists('app/src/chat.jsx'), false, 'chat.jsx 不应存在');
  assert.equal(exists('app/src/ipc-fetch.js'), false, 'ipc-fetch.js 不应存在');
});

test('style.css 的总结卡片样式已删除', () => {
  assert.doesNotMatch(read('app/src/style.css'), /\.chat-round-summary/, '卡片样式不应残留');
});
