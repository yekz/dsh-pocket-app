// 原生设置页清除缓存守卫（先红）。
// Kotlin 行为靠模拟器验证；这里钉住接线与边界：弹窗按电脑分组、四类各自读数与清理、
// 抽屉底部不再承担清缓存入口。守住这些符号，避免改动又退回去自绘一遍。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readNative, nativeSource } from '../helpers/native-source.js';

// gen/ 被 gitignore：全新检出没有镜像，只有本机跑过 Android 构建才有。
const genDir = new URL('../../app/src-tauri/gen/android/app/src/main/java/com/yekz/dshpocket/native/', import.meta.url);
const genAvailable = existsSync(genDir);

const settings = readNative('SettingsView.kt');
const drawer = readNative('DrawerView.kt');
const dialog = (() => {
  try { return readNative('ClearCacheDialog.kt'); } catch { return ''; }
})();
const report = (() => {
  try { return readNative('CacheReport.kt'); } catch { return ''; }
})();
const all = nativeSource();

test('设置页有清除缓存入口，点击弹设置页自己的弹窗', () => {
  assert.match(settings, /"清除缓存"/, '设置页要列出这一行');
  assert.match(settings, /ClearCacheDialog\(activity, shell\)\.show\(\)/, '入口只弹清除缓存弹窗');
});

test('弹窗按电脑分组：机器列表与当前机器都由壳提供', () => {
  assert.ok(dialog.length > 0, 'ClearCacheDialog.kt 必须入库，不能写进 gen/');
  assert.match(dialog, /CacheReport\.groups\(shell\.servers\(\), shell\.currentServerId\)/, '分组只能用地址簿机器与当前机器');
  assert.match(dialog, /class ClearCacheDialog/, '弹窗是独立类，不塞进设置页');
});

test('每台电脑列四类缓存，每行有独立清理键', () => {
  for (const label of ['插件缓存', '图片缓存', '文件缓存', '会话数据']) {
    assert.match(dialog, /"插件缓存"|"图片缓存"|"文件缓存"|"会话数据"/, '四类标签都要出现');
    assert.ok(dialog.includes(`"${label}"`), `缺少 ${label}`);
  }
  assert.match(dialog, /CacheReport\.clear\(/, '清理要走统一报告入口');
  assert.match(dialog, /render\(\)/, '清理完要重画读数');
});

test('四类缓存各自暴露按机器读数，互不串账', () => {
  assert.ok(report.length > 0, 'CacheReport.kt 必须入库');
  assert.match(report, /enum class Kind \{ PLUGIN, IMAGE, FILE, SESSION \}/, '四类要有具名枚举');
  assert.match(report, /data class Group\(/, '分组带四类读数');
  assert.match(report, /PluginCache\.bytesByMachine\(\)/);
  assert.match(report, /NativeImageCache\.bytesByMachine\(/);
  assert.match(report, /CodeViewCache\.bytesByMachine\(/);
  assert.match(report, /SessionStore\.bytesByMachine\(\)/);
});

test('四类清理分别落到各自的清空实现，不互相代劳', () => {
  assert.match(report, /PluginCache\.clear\(/, '插件清本地包');
  assert.match(report, /NativeImageCache\.clear\(/, '图片清字节缓存');
  assert.match(report, /CodeViewCache\.clear\(/, '文件清查看器副本');
  assert.match(report, /SessionStore\.clearServer\(/, '会话只清本地副本');
});

test('图片与文件旧条目没有机器标记时归到当前电脑', () => {
  const image = readNative('NativeImageCache.kt');
  assert.match(image, /fun put\(attachmentId: String, bytes: ByteArray, machine: String/, '新写入记机器 id');
  assert.match(image, /\.machine/, '旁车文件存机器 id，单文件格式不动');
  assert.match(image, /\?\.ifEmpty \{ current \}/, '旧条目按当前电脑归属');
  assert.match(all, /CodeViewCache\.bytesByMachine\(/, '文件缓存同样要按当前电脑归属');
});

test('抽屉底部不再有清理按钮，下拉刷新忙态保留', () => {
  assert.doesNotMatch(drawer, /清理缓存并刷新会话/, '抽屉清缓存入口要撤掉');
  assert.doesNotMatch(drawer, /PluginCache\.clear\(\)/, '抽屉不许再清缓存');
  assert.doesNotMatch(drawer, /cleanGlyph/, '清理图标要从抽屉移除');
  assert.match(drawer, /spinRefresh\(\)/, '下拉刷新仍用原来的忙态');
});

test('新增与改动的 Kotlin 已同步进 gen 镜像', { skip: !genAvailable }, () => {
  const names = [
    'ClearCacheDialog.kt', 'CacheReport.kt', 'CodeViewCache.kt',
    'SettingsView.kt', 'DrawerView.kt', 'Glyphs.kt', 'NativeShell.kt',
    'NativeImageCache.kt', 'PluginCache.kt', 'SessionStore.kt', 'NativeChatView.kt',
  ];
  for (const name of names) {
    const mirror = new URL(
      `../../app/src-tauri/gen/android/app/src/main/java/com/yekz/dshpocket/native/${name}`,
      import.meta.url,
    );
    assert.ok(existsSync(mirror), `${name} 的 gen 镜像缺失，先跑 node tools/patch-android-gradle.mjs`);
    assert.equal(readFileSync(mirror, 'utf8').replaceAll('\r\n', '\n'), readNative(name), `${name} 改了源目录就要同步 gen 镜像`);
  }
});
