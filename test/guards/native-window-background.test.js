import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * 窗口底色守卫。
 *
 * 顶栏深色背景是「纸色 → 透明」的竖向渐变（见 TopBarView.topBarBackground），
 * 透明端没有自己的颜色，透出的是窗口底色。窗口底色由启动时的主题资源解析一次，
 * Activity 的 configChanges 带着 uiMode 不会重建，所以系统日夜切换或抽屉里的手动
 * 翻面都不会重新解析它。浅色启动后切深色，深色顶栏就画在浅色窗口上，下缘成一条
 * 白带，白色标题压在白底上（2026-11-25 真机与模拟器同型）。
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

test('主题应用时窗口底色取主题纸面', () => {
  const body = bodyAfter(patch(), 'private fun applyStatusBarTheme()');
  assert.match(
    body,
    /window\.setBackgroundDrawable\(ColorDrawable\(Theme\.palette\(this\)\.paper\)\)/,
    '窗口底色必须跟着调色板走：顶栏渐变的透明端透出它，写死或留旧值就是一条白带',
  );
});

test('窗口底色与状态栏底色同一次写入，两条主题路径共用', () => {
  const src = patch();
  const remount = bodyAfter(src, 'fun applyTheme()');
  assert.match(remount, /applyStatusBarTheme\(\)/, '重挂里要调这一步');
  const body = bodyAfter(src, 'private fun applyStatusBarTheme()');
  assert.match(body, /window\.statusBarColor\s*=\s*Theme\.palette\(this\)\.paper/, '状态栏纸面仍在同一处取色');
});
