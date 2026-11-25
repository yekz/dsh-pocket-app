import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * 安卓状态栏图标对比度守卫。
 *
 * 现象（2026-11-24 真机）：浅色模式下时间 / 信号 / 电量图标消失，深色模式正常，
 * 弹窗灰遮罩盖上时白图标立刻显形。根因是窗口有 DRAWS_SYSTEM_BAR_BACKGROUNDS，
 * 却既没设 statusBarColor，也没设 isAppearanceLightStatusBars——白色系统图标
 * 透在白色纸面上撞成一片。这些不报错，只在真机上「看不见」，所以钉在这里。
 *
 * 权威源是 patch 脚本里的 MainActivity 模板，gen/ 被 gitignore。
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const patch = () => readFileSync(join(root, 'tools', 'patch-android-gradle.mjs'), 'utf8');

function bodyAfter(src, signature) {
  const at = src.indexOf(signature);
  assert.notEqual(at, -1, `找不到 ${signature}`);
  const close = src.indexOf('\n  }', at);
  assert.notEqual(close, -1, `${signature} 没有闭合`);
  return src.slice(at, close);
}

test('状态栏配色要跟随 Theme：纸面做底色，浅色模式用深色图标', () => {
  const src = patch();
  const body = bodyAfter(src, 'private fun applyStatusBarTheme()');
  assert.match(
    body,
    /window\.statusBarColor\s*=\s*Theme\.palette\(this\)\.paper/,
    '状态栏底色要取主题纸面，不能写死白色：深色模式下白底配白图标同样看不见',
  );
  assert.match(
    body,
    /isAppearanceLightStatusBars\s*=\s*!Theme\.isDark\(this\)/,
    '浅色模式必须请求深色图标（isAppearanceLightStatusBars=true），否则白底白字',
  );
});

test('系统日夜热切换后要重设状态栏配色', () => {
  const src = patch();
  const body = bodyAfter(src, 'override fun onConfigurationChanged(newConfig: Configuration)');
  const remount = bodyAfter(src, 'fun applyTheme()');
  assert.match(
    body,
    /lastNight\s*=\s*night[\s\S]{0,120}?applyTheme\(\)/,
    'configChanges=uiMode 下 Activity 不重建，切完日夜必须主动重挂，图标才会跟着翻色',
  );
  assert.match(
    remount,
    /applyStatusBarTheme\(\)/,
    '重挂里要重设状态栏配色',
  );
});

test('横屏回竖屏恢复状态栏时要重设配色', () => {
  const src = patch();
  const body = bodyAfter(src, 'private fun applyImmersive(landscape: Boolean)');
  assert.match(
    body,
    /controller\.show\(WindowInsetsCompat\.Type\.statusBars\(\)\)[\s\S]{0,160}?applyStatusBarTheme\(\)/,
    '横屏隐藏状态栏再回竖屏，show 只负责显形，配色要在同一次调用里补上',
  );
});
