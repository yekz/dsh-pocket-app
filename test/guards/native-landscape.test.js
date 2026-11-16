import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * 原生壳横屏模式的结构守卫。
 *
 * 判据来自 0.3.85 的注入实现（`syncLand()` + `ORIENT_JS`）：
 * 底栏有一颗横竖屏键，切横屏后顶栏隐藏、页面用桌面 UA 与 `dsh-layout=desktop` 重新加载。
 * 这些都不报错、只在真机上表现为「点了没反应」或「还是手机版」，所以钉在这里。
 *
 * 只查结构与数值，不查 Kotlin 语法（那由 gradle 负责）。
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const native = join(root, 'app', 'src-tauri', 'android', 'native');

function read(name) {
  const path = join(native, name);
  assert.ok(existsSync(path), `${name} 必须存在：横屏能力挂在原生壳上，删了就退回网页壳`);
  return readFileSync(path, 'utf8');
}

function activitySrc() {
  // MainActivity 是 patch 脚本生成的，源在 tools/patch-android-gradle.mjs 的模板字符串里。
  return readFileSync(join(root, 'tools', 'patch-android-gradle.mjs'), 'utf8');
}

test('底栏要有横竖屏键，点了走壳的 setLandscape', () => {
  const bar = read('FootBarView.kt');
  assert.match(bar, /Glyphs\.Orient/, '底栏右侧组要有一枚横竖屏图标（0.3.85 的 #__pocket_orient）');
  assert.match(
    bar,
    /setLandscape\(\s*!\s*shell\.isLandscape\(\)\s*\)/,
    '点击要切到「与当前相反」的方向：写成固定值会导致点两次只在两个死值之间跳',
  );
});

test('横竖屏图标是手机外框 + 旋转箭头，两条 path 与 0.3.85 一致', () => {
  const glyphs = read('Glyphs.kt');
  assert.match(glyphs, /class\s+Orient/, 'Glyphs 里要有 Orient 这个图标');
  assert.match(glyphs, /M17 3\.5A8 8 0 0 1 20\.5 7/, '旋转箭头弧线要与 0.3.85 的 ORIENT_JS 逐字一致');
  assert.match(glyphs, /M20\.5 3\.5v3\.5H17/, '箭头头部要与 0.3.85 的 ORIENT_JS 逐字一致');
  assert.match(glyphs, /2f\s*\*\s*s\s*,\s*7f\s*\*\s*s\s*,\s*22f\s*\*\s*s\s*,\s*17f\s*\*\s*s/, '横屏时外框应是横向矩形（宽 20、高 10）');
  assert.match(glyphs, /7f\s*\*\s*s\s*,\s*2f\s*\*\s*s\s*,\s*17f\s*\*\s*s\s*,\s*22f\s*\*\s*s/, '竖屏时外框应是纵向矩形（宽 10、高 20）');
});

test('横屏时顶栏隐藏（0.3.85 把 #__pocket_top 整个 display:none）', () => {
  const shell = read('NativeShell.kt');
  const renderTopBar = shell.slice(
    shell.indexOf('private fun renderTopBar'),
    shell.indexOf('\n  }', shell.indexOf('private fun renderTopBar')),
  );
  assert.match(
    renderTopBar,
    /isLandscape\(\)/,
    '顶栏可见性要跟着方向走：横屏是电脑布局，留着手机顶栏会挡住页面',
  );
  assert.match(renderTopBar, /View\.GONE/, '横屏时顶栏要 GONE');
});

test('切方向后要重画两条栏，否则图标还停在旧状态', () => {
  const shell = read('NativeShell.kt');
  const setLandscape = shell.slice(
    shell.indexOf('fun setLandscape'),
    shell.indexOf('\n  }', shell.indexOf('fun setLandscape')),
  );
  assert.match(setLandscape, /footBar\?\.render\(\)/, '方向变了要重画底栏：图标形态跟着方向换');
  assert.match(setLandscape, /renderTopBar\(\)/, '方向变了要重画顶栏：横屏要收起它');
});

test('横屏用桌面 UA，竖屏还原默认 UA', () => {
  const src = activitySrc();
  assert.match(src, /DESKTOP_UA/, '横屏要换成桌面 UA：不改 UA 时宿主仍按手机排版，dsh-layout=desktop 也白给');
  assert.match(
    src,
    /landscapeMode\s*==\s*true\)[\s\S]{0,400}?DESKTOP_UA/,
    'applyUserAgent 里要按 landscapeMode 选 UA',
  );
  assert.match(src, /defaultUserAgent/, '竖屏要能还原成系统默认 UA，否则切回去还是电脑版');
});

test('withLayout 拼出的查询串不能把 layout 变成独立参数', () => {
  const src = activitySrc();
  const fn = src.slice(src.indexOf('private fun withLayout'), src.indexOf('inner class OrientationBridge'));
  assert.match(
    fn,
    /kept\s*\+\s*\(\s*"dsh-layout="\s*\+\s*layout\s*\)/,
    'kept 是 List，不加括号会先追加 "dsh-layout="、再追加 layout，拼出 ?dsh-layout=&desktop',
  );
  assert.match(fn, /startsWith\("dsh-layout="\)/, '要先摘掉旧的同名参数，否则会出现两条 dsh-layout');
});

test('三个方向来源都要一致：URL 参数、localStorage、系统方向', () => {
  const src = activitySrc();
  assert.match(src, /true -> "desktop"/, '横屏写 desktop');
  assert.match(src, /false -> "mobile"/, '竖屏写 mobile');
  assert.match(
    src,
    /else -> null/,
    '没设过方向时要留空，让宿主按系统方向自己判断；写死 mobile 会让横屏平板首帧错版',
  );
  assert.match(src, /SCREEN_ORIENTATION_SENSOR_LANDSCAPE/, '横屏要能跟着设备传感器走');
  assert.match(src, /SCREEN_ORIENTATION_SENSOR_PORTRAIT/, '竖屏同理');
});
