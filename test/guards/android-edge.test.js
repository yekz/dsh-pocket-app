import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..', '..');

/**
 * app/src-tauri/gen/ 在 .gitignore 里（Tauri 生成的 Android 工程），
 * 谁在里面直接改 Kotlin 都会在某次 build 之后被冲掉。
 * 原生抽屉手势只能住在 tools/patch-android-gradle.mjs 的模板里——
 * 这个守卫就是钉住这一点：改 Kotlin 必须改模板，而不是改生成物。
 */
test('原生左边缘手势写在 patch 脚本的模板里，不是写在 gen/ 生成物里', () => {
  const src = readFileSync(join(root, 'tools', 'patch-android-gradle.mjs'), 'utf8');
  assert.match(src, /installEdgeStrip\(\)/, '要有左边缘接管条');
  assert.match(src, /EDGE_STRIP_DP/, '接管条宽度要是常量，方便和系统手势区对齐');
  assert.match(src, /addJavascriptInterface\(UiBridge\(\), "PocketUI"\)/, '页面要能回报抽屉开关');
  assert.match(src, /OnBackPressedCallback/, '返回键先收抽屉');
  assert.match(src, /window\.__pocketOpenDrawer/, '接管条靠这个名字开抽屉');
  assert.match(src, /window\.__pocketCloseDrawer/, '返回键靠这个名字关抽屉');
});

test('远程页与本地页都把开抽屉挂到 window 上，壳才调得到', () => {
  const facade = readFileSync(join(root, 'app', 'src-tauri', 'src', 'lib.rs'), 'utf8');
  assert.match(facade, /window\.__pocketOpenDrawer = openDrawer;/, '远程页注入的立面要暴露开抽屉');
  const local = readFileSync(join(root, 'app', 'src', 'main.js'), 'utf8');
  assert.match(local, /window\.__pocketOpenDrawer = openDrawer;/, '本地页也要暴露，设置页/会话页同样能贴边滑');
});

test('左缘手势必须把那一带从系统手势区里排除出去', async () => {
  // 只铺一条透明 View 是不够的：系统手势区里的按下事件不会投递给 App，
  // 看起来就是「贴边滑照样是返回」。排除区有上限（约 200dp/边），所以用居中一条带。
  const src = readFileSync(join(root, 'tools', 'patch-android-gradle.mjs'), 'utf8');
  assert.match(src, /systemGestureExclusionRects = listOf/, '原生接管条要设置 systemGestureExclusionRects');
  assert.match(src, /const val EDGE_BAND_DP = 200\.0/, '排除带高度作为常量暴露，便于调');
  assert.match(src, /addOnLayoutChangeListener/, '布局变化后要重新申请排除区');
});
