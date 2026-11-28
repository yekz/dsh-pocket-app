import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readNative } from '../helpers/native-source.js';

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

// 方向是 Activity 的属性，用户改的时候人就在屏幕前——底栏那颗键够了。
// 设置页再列一行「屏幕方向」，等于把同一个开关摆两处。
test('设置页不再列屏幕方向', () => {
  const settings = read('SettingsView.kt');
  assert.doesNotMatch(settings, /屏幕方向/, '设置页不该再有这一行');
});

test('底栏要有横竖屏键，点了走壳的 setLandscape', () => {
  const bar = read('FootBarView.kt');
  assert.match(bar, /Glyphs\.Orient/, '底栏右侧组要有一枚横竖屏图标（0.3.85 的 #__pocket_orient）');
  assert.match(
    bar,
    /setLandscape\(\s*!\s*shell\.isLandscape\(\)\s*\)/,
    '点击要切到「与当前相反」的方向：写成固定值会导致点两次只在两个死值之间跳',
  );
});

test('横竖屏图标是手机外框 + 旋转箭头，机身随方向横竖变化', () => {
  const glyphs = read('Glyphs.kt');
  const orient = glyphs.slice(
    glyphs.indexOf('class Orient'),
    glyphs.indexOf('\n  }', glyphs.indexOf('override fun onDraw', glyphs.indexOf('class Orient'))),
  );
  assert.ok(orient, 'Glyphs 里要有 Orient 这个图标');
  // 不再逐字照抄 0.3.85 那两条 path：那是给网页里 20px 的 SVG 用的，
  // 缩到 15dp 后弧线与箭头糊成一团，用户嫌丑。这里只钉住行为——
  // 机身是横竖两个方向的圆角矩形，另有一段弧 + 箭头表示「转一下」。
  assert.match(orient, /if \(landscape\) body\.set\(/, '横屏与竖屏要画两种机身');
  assert.match(orient, /drawPath\(arc/, '要有那段旋转箭头弧线');
  assert.match(orient, /drawPath\(head/, '箭头是个折角');
  const portrait = orient.slice(orient.indexOf('else body.set'), orient.indexOf('canvas.drawRoundRect'));
  const [px1, py1, px2, py2] = portrait.match(/-?\d+(?:\.\d+)?f \* s/g).map((v) => parseFloat(v));
  assert.ok(py2 - py1 > px2 - px1, '竖屏机身要是纵向的（高 > 宽）');
  const land = orient.slice(orient.indexOf('if (landscape) body.set'), orient.indexOf('else body.set'));
  const [lx1, ly1, lx2, ly2] = land.match(/-?\d+(?:\.\d+)?f \* s/g).map((v) => parseFloat(v));
  assert.ok(lx2 - lx1 > ly2 - ly1, '横屏机身要是横向的（宽 > 高）');
});

test('横屏时顶栏隐藏（0.3.85 把 #__pocket_top 整个 display:none）', () => {
  const shell = readNative('NativeShell.kt');
  const renderTopBar = shell.slice(
    shell.indexOf('private fun renderTopBar'),
    shell.indexOf('\n  }', shell.indexOf('private fun renderTopBar')),
  );
  // 可见性只有一处实现：顶栏重画时直接用它，右侧积分面板打开时也用它判断「藏完再露出来该是什么」。
  const visibility = shell.slice(
    shell.indexOf('private fun topBarVisibility'),
    shell.indexOf('\n  }', shell.indexOf('private fun topBarVisibility')),
  );
  assert.match(
    visibility,
    /isLandscape\(\)/,
    '顶栏可见性要跟着方向走：横屏是电脑布局，留着手机顶栏会挡住页面',
  );
  assert.match(visibility, /View\.GONE/, '横屏时顶栏要 GONE');
  assert.match(renderTopBar, /topBarVisibility\(\)/, '重画顶栏要按方向取可见性，别绕过它');
});

test('右侧积分面板打开时只收顶栏，竖轨已归零仍重算边距', () => {
  const shell = readNative('NativeShell.kt');
  const atRail = shell.indexOf('private fun railPx');
  const railPx = shell.slice(atRail, atRail + 120);
  assert.match(railPx, /private fun railPx\(\): Int = 0/, '底栏移除后横屏不再留竖轨宽度');
  const hide = shell.slice(shell.indexOf('fun setChromeHidden'), shell.indexOf('\n  }', shell.indexOf('fun setChromeHidden')));
  assert.match(hide, /topBar\?\.visibility = if \(hidden\) View\.GONE else topBarVisibility\(\)/, '面板打开只收顶栏');
  assert.match(hide, /applyRailSpace\(\)/, '藏完顶栏仍按当前版式重算页面边距');
});

test('切方向后重画顶栏并重算页面边距', () => {
  const shell = readNative('NativeShell.kt');
  const setLandscape = shell.slice(
    shell.indexOf('fun setLandscape'),
    shell.indexOf('\n  }', shell.indexOf('fun setLandscape')),
  );
  assert.match(setLandscape, /renderTopBar\(\)/, '方向变了要重画顶栏：横屏要收起它');
  assert.match(setLandscape, /applyRailSpace\(\)/, '方向变了要重算页面边距');
  assert.doesNotMatch(setLandscape, /footBar/, '底栏已移除，不再重画');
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
