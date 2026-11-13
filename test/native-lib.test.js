// 原生库体检：0.3.57 那次是裸 cargo build --release 打出来的 dev 模式 .so
// （5,862,304 B，前端资源没编进去），装上只有一行红字
// 「Failed to request http://localhost:1420/」。这个判据不用装机就能看出来。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasEmbeddedFrontend, devModeProblem } from '../tools/native-lib.mjs';

// 生产包的 .so 里能搜到内嵌的前端入口文件（tauri 把 dist/ 塞进二进制）
const PRODUCTION = Buffer.concat([
  Buffer.from('libdsh_pocket_app_lib'),
  Buffer.from('/assets/index-CXexU50C.js'),
  Buffer.from('\0sqlite3\0'),
]);
const DEV_MODE = Buffer.from('libdsh_pocket_app_lib\0sqlite3\0MainActivity\0tauri.conf.json\0');

test('生产 .so 认得出内嵌前端资源', () => {
  assert.equal(hasEmbeddedFrontend(PRODUCTION), true);
});

test('dev 模式 .so 里搜不到内嵌前端资源', () => {
  assert.equal(hasEmbeddedFrontend(DEV_MODE), false);
});

test('dev 模式的包给出可定位原因，不是静默放行', () => {
  const problem = devModeProblem(DEV_MODE);
  assert.match(problem, /dev/);
  assert.match(problem, /tauri android build/, '要告诉人用哪条命令重打');
});

test('生产包没有抱怨', () => {
  assert.equal(devModeProblem(PRODUCTION), '');
});
