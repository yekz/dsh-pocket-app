// 旧聊天页的历史代理模块已删除：本地页只保留落地协调器，历史由原生层取数。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const moduleUrl = new URL('../app/src/history-agent.js', import.meta.url);
const mainUrl = new URL('../app/src/main.js', import.meta.url);

test('旧历史代理模块不再存在', () => {
  assert.equal(existsSync(moduleUrl), false, 'app/src/history-agent.js 已删除');
});

test('主入口不再导入旧历史代理', () => {
  const main = readFileSync(mainUrl, 'utf8');
  assert.doesNotMatch(main, /history-agent/, 'main.js 不再引用已删除模块');
  assert.match(main, /createLandingCoordinator/, '落地代次由协调器统一管理');
});
