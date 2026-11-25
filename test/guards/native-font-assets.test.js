// 原生字体资源守卫：设计稿的字体必须真的打进 APK，且被 Theme 加载。
// 只存在于 design/ 的 woff2 网页用不了；Android 的 Typeface 只认 assets 里的 ttf。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { nativeSource, readNative } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const fontDir = new URL('app/src-tauri/android/fonts/', root);
const patchScript = new URL('tools/patch-android-gradle.mjs', root);

const FONTS = [
  'inter-regular.ttf',
  'inter-semibold.ttf',
  'noto-serif-regular.ttf',
  'noto-serif-semibold.ttf',
  'jetbrains-mono-regular.ttf',
  'jetbrains-mono-semibold.ttf',
];

test('三套字体的静态 TTF 都在原生 assets 源目录', () => {
  for (const name of FONTS) {
    assert.ok(existsSync(new URL(name, fontDir)), '缺少字体文件 ' + name);
  }
});

test('字体文件是真 TTF，不是改了后缀的 WOFF2', () => {
  for (const name of FONTS) {
    const bytes = readFileSync(new URL(name, fontDir)).subarray(0, 4);
    assert.equal(bytes.toString('hex'), '00010000', `${name} 必须是 TTF，Android 的 createFromAsset 不认 WOFF2`);
  }
});

test('构建脚本把字体拷进 gen 的 assets/fonts', () => {
  const patch = readFileSync(patchScript, 'utf8');
  assert.match(patch, /src-tauri', 'android', 'fonts'/, '源目录要是 android/fonts');
  assert.match(patch, /'src', 'main', 'assets', 'fonts'/, '目标要是 gen 的 assets/fonts');
  assert.match(patch, /\.ttf/, '只拷 ttf，不拷 woff2');
});

test('Theme 用 createFromAsset 加载三套字体', () => {
  const theme = readNative('Theme.kt');
  assert.match(theme, /createFromAsset/, '必须真加载 assets 字体');
  for (const path of ['inter-regular', 'noto-serif-regular', 'jetbrains-mono-regular']) {
    assert.ok(theme.includes(path + '.ttf'), 'Theme 未引用 ' + path);
  }
  assert.doesNotMatch(nativeSource(), /TypefaceSpan\("(serif|monospace)"/);
});
