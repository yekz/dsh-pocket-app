// 全局 snack（Toast）配色守卫：深色主题下不能白底白字。
// Kotlin 的视觉呈现靠 MuMu 真机验证；这里钉住「固定深底 + 白字」的接线契约，
// 防止有人再把背景接回随主题翻转的 palette.ink。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const shell = readNative('NativeShell.kt');
const theme = readNative('Theme.kt');

const bodyOf = (src, sig) => {
  const s = src.indexOf(sig);
  if (s < 0) return '';
  const e = src.indexOf('\n  }', s);
  return e < 0 ? src.slice(s) : src.slice(s, e);
};

test('flash 的背景用固定深底，不接随主题翻转的 ink', () => {
  const flash = bodyOf(shell, 'override fun flash(message: String)');
  assert.ok(flash.length > 0, 'NativeShell.flash 必须存在');
  assert.match(flash, /snack\.setBackgroundDrawable\(Theme\.rounded\(Theme\.snackBg,/, 'snack 背景应取 Theme.snackBg 固定深底');
  assert.doesNotMatch(flash, /palette\([^)]*\)\.ink/, 'snack 背景不能再取 palette.ink：深色主题下它翻成近白，白字看不见');
});

test('Theme.snackBg 只定义一次且为深色', () => {
  const defs = theme.match(/\bval\s+snackBg\s*=/g) ?? [];
  assert.equal(defs.length, 1, 'snackBg 应在 Theme 里只定义一次，两套主题共用同一个深底');
  const m = theme.match(/\bval\s+snackBg\s*=\s*0x([0-9A-Fa-f]{8})\.toInt\(\)/);
  assert.ok(m, 'snackBg 应是 ARGB 字面量 0xAARRGGBB.toInt()');
  const rgb = m[1].slice(2);
  const r = parseInt(rgb.slice(0, 2), 16);
  const g = parseInt(rgb.slice(2, 4), 16);
  const b = parseInt(rgb.slice(4, 6), 16);
  assert.ok((r + g + b) / 3 < 0x70, `snackBg 应是深色，实测 rgb=(${r},${g},${b})`);
});

test('snack 文字保持白色，深底上才读得清', () => {
  const decl = bodyOf(shell, 'private val snack =');
  assert.ok(decl.length > 0, 'snack 声明必须存在');
  assert.match(decl, /Color\.WHITE/, 'snack 文字应保持白色');
});
