// B1：Activity 不再存抽屉开关镜像，只读状态存储。
// 现在 handleBack 清一份镜像、Shell 清另一份，返回键要多按一次。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const template = () =>
  readFileSync(new URL('../../tools/patch-android-gradle.mjs', import.meta.url), 'utf8');

test('Activity 不再自持左右抽屉开关', () => {
  const src = template();
  assert.doesNotMatch(src, /private var drawerOpen/, 'drawerOpen 只在 Store');
  assert.doesNotMatch(src, /private var rightDrawerOpen/, 'rightDrawerOpen 只在 Store');
});

test('Activity 的返回链从状态存储派生', () => {
  const src = template();
  assert.match(src, /isRightDrawerOpen\(\)/, '返回键问 Store 的右抽屉状态');
  assert.match(src, /isDrawerOpen\(\)/, '返回键问 Store 的左抽屉状态');
});
