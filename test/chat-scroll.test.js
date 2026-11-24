// 旧聊天页的滚动控制模块已删除：滚动与历史加载由原生层承担。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const moduleUrl = new URL('../app/src/chat-scroll.js', import.meta.url);
const mainUrl = new URL('../app/src/main.js', import.meta.url);

test('旧滚动控制模块不再存在', () => {
  assert.equal(existsSync(moduleUrl), false, 'app/src/chat-scroll.js 已删除');
});

test('主入口不再导入旧滚动控制模块', () => {
  const main = readFileSync(mainUrl, 'utf8');
  assert.doesNotMatch(main, /chat-scroll/, 'main.js 不再引用已删除模块');
});
