// 原生主题色守卫：色值只存在手机本地，Theme.palette 是唯一换色出口。
// Kotlin 行为靠模拟器目视验收；这里钉住接线、校验与默认色不被误改。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { nativeSource, readNative } from '../helpers/native-source.js';

// gen/ 被 gitignore：全新检出没有镜像，只有本机跑过 Android 构建才有。
const genDir = new URL('../../app/src-tauri/gen/android/app/src/main/java/com/yekz/dshpocket/native/', import.meta.url);
const genAvailable = existsSync(genDir);

const theme = readNative('Theme.kt');
const settings = readNative('SettingsView.kt');
const all = nativeSource();
const readMaybe = (name) => {
  try {
    return readNative(name);
  } catch {
    return '';
  }
};
const prefs = () => readMaybe('ThemeColorPrefs.kt');
const dialog = () => readMaybe('ThemeColorDialog.kt');

function body(source, signature) {
  const at = source.indexOf(signature);
  assert.ok(at >= 0, `找不到 ${signature}`);
  const open = source.indexOf('{', at);
  const close = source.indexOf('\n  }', open);
  assert.ok(close > open, `${signature} 没有找到函数体结尾`);
  return source.slice(open, close);
}

test('主题色偏好独立存一个十六进制色值，坏输入回退默认', () => {
  const p = prefs();
  assert.match(p, /object ThemeColorPrefs/, '要有独立的偏好对象');
  assert.match(p, /KEY_COLOR\s*=\s*"accent_hex"/, 'key 只定义一次');
  assert.match(p, /fun custom\(context: Context\): Int\?/, '未设置时返回 null');
  assert.match(p, /fun remember\(context: Context, hex: String\?\)/, '保存入口接受空值恢复默认');
  assert.match(p, /fun parse\(input: String\): Int\?/, '要有独立校验函数');
  assert.match(p, /removePrefix\("#"\)/, '允许带井号输入');
  assert.match(p, /raw\.length\s*!=\s*3\s*&&\s*raw\.length\s*!=\s*6/, '只收三位或六位');
  assert.match(p, /0..9|'0'\.\.'9'/, '非十六进制字符要被拒');
});

test('默认陶土常量保持不变，只有自定义色才派生', () => {
  assert.match(theme, /clay = 0xFFD97757\.toInt\(\)/, '浅色默认仍是陶土');
  assert.equal((theme.match(/clay = 0xFFD97757\.toInt\(\)/g) || []).length, 2, '深浅两份默认都要在');
  assert.match(theme, /clayWash = 0x24D97757/, '浅色 wash 透明度不变');
  assert.match(theme, /clayWash = 0x29D97757/, '深色 wash 透明度不变');
});

test('palette 是唯一换色出口，自定义色派生四档陶土', () => {
  const palette = body(theme, 'fun palette(context: Context): Palette');
  assert.match(palette, /ThemeColorPrefs\.custom\(context\)/, '每次取色都要读偏好');
  assert.match(palette, /accentPalette\(/, '走派生函数，不就地改默认调色板');
  const accent = body(theme, 'private fun accentPalette(');
  assert.match(accent, /clay =/, '主色换成用户色');
  assert.match(accent, /clayDeep =/, '深一档跟着换');
  assert.match(accent, /clayWash =/, '淡底跟着换');
  assert.match(accent, /clayText =/, '文字色跟着换');
  assert.match(accent, /copy\(/, '在默认调色板上复制，其余色不动');
});

test('文字色按对比度校准，深色主题反向提亮', () => {
  assert.match(theme, /colorToHSV/, '派生用 HSV，避免手算溢出');
  assert.match(theme, /4\.5f/, '文字色过 AA 正文档');
  const readable = body(theme, 'private fun readableAccent(');
  assert.match(readable, /if \(dark\)/, '明暗主题走相反的调光方向');
  assert.match(readable, /contrast\(/, '用对比度函数判断，不靠固定档数');
});

test('设置页底栏有主题色入口，显示当前色值', () => {
  assert.match(settings, /settingRow\("主题色", themeValue\)/, '底栏要有一行入口');
  assert.match(settings, /ThemeColorDialog\(activity, shell\)\.show\(\)/, '点击弹选色框');
  const footer = body(settings, 'private fun renderFooter()');
  assert.match(footer, /themeValue\.text\s*=/, '当前值跟着数据变');
  assert.match(footer, /ThemeColorPrefs\.custom\(/, '读数从偏好来');
});

test('选色弹窗有预设色板与手填框，保存后立刻重挂壳', () => {
  const d = dialog();
  assert.match(d, /class ThemeColorDialog/, '要有独立弹窗');
  assert.match(d, /ThemeColorPrefs\.PRESETS/, '预设色板来自同一处定义');
  assert.match(d, /EditText\(/, '允许手填色值');
  assert.match(d, /ThemeColorPrefs\.parse\(/, '保存前校验输入');
  assert.match(d, /ThemeColorPrefs\.remember\(/, '校验通过才落盘');
  assert.match(d, /shell\.applyTheme\(\)/, '重挂原生壳让已建的 View 一起换色');
  assert.match(d, /恢复默认/, '要能回到陶土色');
  assert.doesNotMatch(d, /eval\(|loadUrl\(|setDefaultNightMode/, '不下发网页，也不改系统 uiMode');
});

test('品牌图标沿用原色，不被主题色设置改掉', () => {
  assert.match(readNative('BrandMarks.kt'), /#D97757/, '品牌图标是素材，不随 UI 强调色变');
  assert.ok(all.includes('object ThemeColorPrefs'), '偏好对象要接入原生壳源码集');
});

test('改动的 Kotlin 已同步进 gen 镜像', { skip: !genAvailable }, () => {
  for (const name of ['Theme.kt', 'ThemeColorPrefs.kt', 'ThemeColorDialog.kt', 'SettingsView.kt']) {
    const mirror = new URL(`../../app/src-tauri/gen/android/app/src/main/java/com/yekz/dshpocket/native/${name}`, import.meta.url);
    assert.ok(existsSync(mirror), `${name} 的 gen 镜像缺失，先跑 node tools/patch-android-gradle.mjs`);
    assert.equal(readFileSync(mirror, 'utf8').replaceAll('\r\n', '\n'), readNative(name), `${name} 改了源目录就要同步 gen 镜像`);
  }
});
