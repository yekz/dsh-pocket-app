// 旧聊天页的运行状态模块已删除：状态由原生层与落地协调器承担。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const moduleUrl = new URL('../app/src/run-status.js', import.meta.url);
const mainUrl = new URL('../app/src/main.js', import.meta.url);

test('旧运行状态模块不再存在', () => {
  assert.equal(existsSync(moduleUrl), false, 'app/src/run-status.js 已删除');
});

test('主入口不再导入旧运行状态模块', () => {
  const main = readFileSync(mainUrl, 'utf8');
  assert.doesNotMatch(main, /run-status/, 'main.js 不再引用已删除模块');
});
