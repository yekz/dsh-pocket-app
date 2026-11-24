// 旧聊天页的本地历史缓存模块已删除：历史回包由原生层与新取数面负责。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const moduleUrl = new URL('../app/src/history-cache.js', import.meta.url);
const mainUrl = new URL('../app/src/main.js', import.meta.url);

test('旧历史缓存模块不再存在', () => {
  assert.equal(existsSync(moduleUrl), false, 'app/src/history-cache.js 已删除');
});

test('主入口不再导入旧历史缓存', () => {
  const main = readFileSync(mainUrl, 'utf8');
  assert.doesNotMatch(main, /history-cache/, 'main.js 不再引用已删除模块');
});
