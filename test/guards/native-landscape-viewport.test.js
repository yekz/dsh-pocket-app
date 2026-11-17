// 横屏视口的契约守卫（0.3.118 起：抽屉覆盖式，视口只让出右侧竖轨）。
//
// 背景分三层：
// 1. 横屏曾用 `width=1280, initial-scale=<fit>` 指望缩放把 1280 CSS 塞进可用宽度。
//    Android WebView 不重新应用动态改出来的 initial-scale，页面始终按 1280 CSS 排版。
// 2. 0.3.114 改成把「可用宽度」拼进 meta width，Android WebView 对加载后动态改的
//    `<meta viewport width=...>` 同样不重新应用，壳再平移 WebView → 抽屉与正文之间
//    露一条白带（真机报告，878 CSS 宽设备复现）。
// 3. 0.3.117 改成物理窄化 WebView 宽度，视口真变窄了，但布局模式仍按「横屏=电脑版」
//    钉死 —— 窄视口里的电脑版布局把正文挤到右侧，左边留出 30% 纯白（真机 0.3.117）。
//
// 现在改成：视口只让出右侧竖轨，页面宽度不再随抽屉变化；左抽屉改成覆盖式，
// 盖在正文上并压一层遮罩，正文既不收窄也不位移。宽度不变就没有白带可言。
// 这里钉住这些事，任何一条回退白带就会回来。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const shell = readFileSync(join(root, 'app', 'src-tauri', 'android', 'native', 'NativeShell.kt'), 'utf8');
const rust = readFileSync(join(root, 'app', 'src-tauri', 'src', 'lib.rs'), 'utf8');

/** 取一个 Kotlin 函数体（到第一个「两空格缩进的右花括号」为止）。 */
function body(name) {
  const at = shell.indexOf(name);
  assert.notEqual(at, -1, `NativeShell.kt 里要有 ${name}`);
  const end = shell.indexOf('\n  }', at);
  return shell.slice(at, end === -1 ? undefined : end);
}

test('横屏视口用 device-width，meta 不再拼任何数字宽度', () => {
  const fn = body('private fun applyContentInset');
  assert.ok(
    !/width=1280/.test(fn),
    '不能再用 width=1280：Android WebView 不重新应用动态改出来的 initial-scale',
  );
  assert.ok(
    !/width=' \+/.test(fn),
    '不能把算出来的可用宽度拼进 meta：Android WebView 对加载后动态改的 width 同样不重新应用，'
      + '页面仍按整屏宽排版，壳再平移 WebView 就露出白带（用户真机 0.3.114 报告）',
  );
  assert.match(fn, /width=device-width/, '横屏要写 device-width：视口宽度由 WebView 自己的宽度决定');
  assert.match(fn, /initial-scale=1/, 'initial-scale 固定 1，缩放不参与排版');
});

test('壳声明视口主权：__pocketNativeViewport + data-pocket-native', () => {
  const fn = body('private fun applyContentInset');
  assert.match(fn, /__pocketNativeViewport/, '壳要在页面里立标志，声明 viewport 由原生壳接管');
  assert.match(fn, /data-pocket-native/, '壳要在 documentElement 挂属性，页面 CSS 据此豁免双扣规则');
});

test('横屏视口只让出右侧竖轨，抽屉不再改页面宽度', () => {
  const rail = body('private fun applyRailSpace');
  assert.match(rail, /setMargin\(0, railPx\(\), 0L\)/,
    '横屏视口 = 屏幕宽 − 竖轨；抽屉开着也不能再收窄，否则页面重排后右侧留白');
  assert.ok(!/drawerWidth/.test(rail), '视口宽度不能随抽屉宽度变：宽度一变就重排，白带就是这么来的');

  const shift = body('private fun applyShift');
  assert.match(shift, /if \(isLandscape\(\)\) \{\s*\n\s*setMargin\(0, railPx\(\), 0L\)\s*\n\s*return/,
    'applyShift 横屏分支只对一次竖轨宽度，正文不位移');
  assert.match(shift, /listOfNotNull\(webView, topBar, footBar\)/, '竖屏仍要三样一起推');
});

test('横屏抽屉是覆盖式：不位移 WebView、不物理窄化', () => {
  assert.ok(
    !shell.includes('private fun applyLandscapeFrame'),
    'applyLandscapeFrame（按抽屉收窄 + 右移 WebView）已退役：正是它把正文挤成窄列',
  );
  assert.ok(
    !shell.includes('private fun applyPageDrawerInset'),
    'applyPageDrawerInset（把抽屉扣进 meta 宽度）已退役：重排不再由抽屉驱动',
  );
  assert.ok(
    !shell.includes('private fun availOf'),
    'availOf（把可用宽度拼进 meta）已退役：meta 只写 device-width',
  );
  const shift = body('private fun applyShift');
  const land = shift.slice(shift.indexOf('if (isLandscape())'), shift.indexOf('val shift ='));
  assert.ok(!/webView/.test(land), '横屏分支不能碰 webView.translationX：抽屉盖上去，正文不许动');
});

test('横屏开抽屉压一层遮罩，点遮罩或返回键都能收', () => {
  const open = body('fun openDrawer');
  assert.match(open, /scrim\.visibility = if \(isLandscape\(\)\) View\.VISIBLE else View\.GONE/,
    '覆盖式抽屉要压遮罩，否则用户分不清哪里可点');
  const close = body('fun closeDrawer');
  assert.match(close, /scrim\.visibility = View\.GONE/, '关抽屉要把遮罩收掉');
  assert.match(shell, /scrim\.setOnClickListener \{ closeDrawer\(\) \}/, '点遮罩要能关抽屉');
  assert.ok(
    !/scrim\.setBackgroundColor\(Color\.TRANSPARENT\)/.test(shell),
    '遮罩不能是全透明的：全透明等于没盖，用户仍会看到正文被抽屉切一半',
  );
});

test('注入脚本 syncLand 认壳的标志，不再抢写 width=1280', () => {
  const at = rust.indexOf('function syncLand()');
  assert.notEqual(at, -1, 'lib.rs 要有 syncLand');
  const fn = rust.slice(at, at + 4000);
  assert.match(fn, /__pocketNativeViewport/,
    '壳物理改视口会触发 resize，syncLand 若把 meta 抢回 width=1280，页面又按 1280 CSS 全宽排版 → 白带回来');
  assert.ok(/if \(!window\.__pocketNativeViewport\)/.test(fn), 'meta 段要包在取反门里');
});

test('页面 CSS 的 100vw 双扣规则豁免原生壳', () => {
  const at = rust.indexOf('width:calc(100vw - var(--bar-rail))!important');
  assert.notEqual(at, -1, 'BAR_CSS 里仍有横屏扣竖轨的规则');
  const lineStart = rust.lastIndexOf('\n', at) + 1;
  const selector = rust.slice(lineStart, rust.indexOf('{', at));
  assert.match(selector, /:not\(\[data-pocket-native\]\)/,
    '原生壳的视口已经是可用宽度；这条 CSS 再扣 56px 会在正文右侧留一条缝');
});
