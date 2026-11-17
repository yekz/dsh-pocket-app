// 横屏视口的契约守卫（0.3.117 起：物理窄化 WebView）。
//
// 背景分两层：
// 1. 横屏曾用 `width=1280, initial-scale=<fit>` 指望缩放把 1280 CSS 塞进可用宽度。
//    Android WebView 不重新应用动态改出来的 initial-scale，页面始终按 1280 CSS 排版。
// 2. 0.3.114 改成把「可用宽度」拼进 meta width，但 Android WebView 对页面加载后
//    动态改的 `<meta viewport width=...>` 同样不重新应用 —— 页面仍按整屏宽排版，
//    壳又用 translationX 把 WebView 右推抽屉宽，抽屉与正文之间就露出一条白带
//    （用户真机 0.3.114 报告；878 CSS 宽设备复现，640 CSS 宽因 320 下限兜底被掩盖）。
//
// 现在改成物理窄化：横屏把 WebView 的 layoutParams.width 写成「父宽 − 竖轨 − 抽屉」，
// 视口真的变窄，页面按 device-width 自己重排；meta 不再拼任何数字宽度。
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
  assert.match(fn, /width=device-width/, '横屏要写 device-width：视口宽度由物理窄化的 WebView 决定');
  assert.match(fn, /initial-scale=1/, 'initial-scale 固定 1，缩放不参与排版');
});

test('壳声明视口主权：__pocketNativeViewport + data-pocket-native', () => {
  const fn = body('private fun applyContentInset');
  assert.match(fn, /__pocketNativeViewport/, '壳要在页面里立标志，声明 viewport 由原生壳接管');
  assert.match(fn, /data-pocket-native/, '壳要在 documentElement 挂属性，页面 CSS 据此豁免双扣规则');
});

test('横屏物理窄化 WebView 宽度：父宽 − max(竖轨, 右抽屉) − 左抽屉', () => {
  const fn = body('private fun applyLandscapeFrame');
  assert.match(fn, /val rail = railPx\(\)/, '先取竖轨宽度');
  assert.match(fn, /maxOf\(rail, Math\.round\(rightPx\)\)/, '右侧让位取竖轨与右抽屉的较大者：右面板本来就盖住竖轨');
  assert.match(fn, /setMargin\(0,/, '宽度经 setMargin 落到 layoutParams.width，视口才真变窄');
  assert.match(fn, /translationX/, 'WebView 视图仍要右移左抽屉的量，落在「抽屉右侧、竖轨左侧」');
});

test('横屏不再走「缩视口 meta + 整体平移」双让位', () => {
  assert.ok(
    !shell.includes('private fun applyPageDrawerInset'),
    'applyPageDrawerInset（把抽屉扣进 meta 宽度）已退役：重排由物理窄化完成',
  );
  assert.ok(
    !shell.includes('private fun availOf'),
    'availOf（把可用宽度拼进 meta）已退役：meta 只写 device-width',
  );
  const push = body('fun pushDrawer');
  assert.ok(!/applyPageDrawerInset/.test(push), 'pushDrawer 横屏只经 applyShift 落物理窄化，不再改 meta 宽度');
  const shift = body('private fun applyShift');
  assert.match(shift, /if \(isLandscape\(\)\) \{\s*\n\s*applyLandscapeFrame\(durationMs\)\s*\n\s*return/,
    'applyShift 横屏分支转物理窄化；竖屏保持整屏宽 + 平移三件套');
  assert.match(shift, /listOfNotNull\(webView, topBar, footBar\)/, '竖屏仍要三样一起推');
});

test('注入脚本 syncLand 认壳的标志，不再抢写 width=1280', () => {
  const at = rust.indexOf('function syncLand()');
  assert.notEqual(at, -1, 'lib.rs 要有 syncLand');
  const fn = rust.slice(at, at + 4000);
  assert.match(fn, /__pocketNativeViewport/,
    '壳物理窄化 WebView 会触发 resize，syncLand 若把 meta 抢回 width=1280，页面又按 1280 CSS 全宽排版 → 白带回来');
  assert.ok(/if \(!window\.__pocketNativeViewport\)/.test(fn), 'meta 段要包在取反门里');
});

test('页面 CSS 的 100vw 双扣规则豁免原生壳', () => {
  const at = rust.indexOf('width:calc(100vw - var(--bar-rail))!important');
  assert.notEqual(at, -1, 'BAR_CSS 里仍有横屏扣竖轨的规则');
  const lineStart = rust.lastIndexOf('\n', at) + 1;
  const selector = rust.slice(lineStart, rust.indexOf('{', at));
  assert.match(selector, /:not\(\[data-pocket-native\]\)/,
    '原生壳已物理窄化视口，100vw 就是可用宽度；这条 CSS 再扣 56px 会在正文右侧留一条缝');
});
