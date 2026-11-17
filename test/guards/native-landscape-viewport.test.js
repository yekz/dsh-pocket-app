// 横屏视口宽度的契约守卫。
//
// 背景：横屏曾用 `width=1280, initial-scale=<fit>` 把 1280 CSS 缩进可用宽度。Android
// WebView 不重新应用动态改出来的 initial-scale，页面始终按 1280 CSS 排版（640 CSS 屏
// 上就是 7680 px 物理宽），窗口只显示其中一段 —— 真机上表现为左侧一条黑带、抽屉打开
// 时正文被整体推出屏幕、关掉抽屉后仍有残留留白。
//
// 现在改成把「可用宽度」直接写进 width，让页面按真实视口重排；initial-scale 固定为 1，
// 不再靠缩放承担排版。这里钉住四件事，任何一条回退都会让上面那三个现象回来。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const shell = readFileSync(join(root, 'app', 'src-tauri', 'android', 'native', 'NativeShell.kt'), 'utf8');

/** 取一个 Kotlin 函数体（到第一个「两空格缩进的右花括号」为止）。 */
function body(name) {
  const at = shell.indexOf(name);
  assert.notEqual(at, -1, `NativeShell.kt 里要有 ${name}`);
  const end = shell.indexOf('\n  }', at);
  return shell.slice(at, end === -1 ? undefined : end);
}

test('横屏视口按可用宽度排版，不再写死 1280 让 initial-scale 去缩', () => {
  const fn = body('private fun applyContentInset');
  assert.ok(
    !/width=1280/.test(fn),
    '横屏不能再用 width=1280：Android WebView 不重新应用动态改出来的 initial-scale，'
      + '页面会按 1280 CSS 全宽排版，窗口只能显示其中一段（左侧黑带 + 正文被推出屏幕）',
  );
  assert.match(
    fn,
    /width=' \+ \$availCss/,
    '横屏要把可用宽度拼进 viewport 的 width，页面才会按真实视口重排（媒体查询认视口宽度）',
  );
});

test('横屏的 initial-scale 固定为 1，缩放不参与排版', () => {
  const fn = body('private fun applyContentInset');
  assert.match(fn, /initial-scale=1/, '横屏要写死 initial-scale=1');
  assert.ok(
    !/initial-scale=' \+ \$(fit|ratio|scale)/.test(fn),
    'initial-scale 不能再拼一个算出来的比例：动态值不生效，看着就是「设了等于没设」',
  );
});

test('可用宽度 = 屏幕 CSS 宽 − 竖轨 − 抽屉，且不折算成 1280 的比例', () => {
  const fn = body('private fun availOf');
  assert.match(fn, /widthPixels \/ dm\.density/, '可用宽度要从屏幕物理宽折算 CSS 宽');
  assert.match(fn, /railPx \/ dm\.density/, '要扣掉竖轨占的 CSS 宽');
  assert.match(fn, /drawerPx \/ dm\.density/, '要扣掉抽屉占的 CSS 宽');
  assert.match(fn, /coerceAtLeast\(320f\)/, '下限 320 CSS：再窄页面就没法排了');
  assert.ok(
    !/\/ 1280f/.test(fn),
    '可用宽度不能再折算成「相对 1280 的缩放比」：那个比值正是 initial-scale 不生效时被丢掉的东西',
  );
});

test('横屏位移不推右侧竖轨：竖轨固定贴屏幕右缘', () => {
  const fn = body('private fun applyShift');
  assert.match(fn, /val shift = leftPx - rightPx/, '两份位移仍要合成一条，否则后写的会顶掉先写的');
  assert.match(
    fn,
    /if \(isLandscape\(\)\)[\s\S]{0,240}?listOfNotNull\(webView, topBar\)/,
    '横屏只推正文（顶栏横屏本就 GONE，留着无害）：竖轨是给页面让位用的标尺，'
      + '被推走就会在右缘留下一条与页面无关的空白',
  );
  assert.match(
    fn,
    /listOfNotNull\(webView, topBar, footBar\)/,
    '竖屏仍要三样一起推：顶底栏跟着正文走，抽屉才不会「盖住」',
  );
});

test('横屏抽屉只改可用宽度，不再额外整体平移正文', () => {
  const fn = body('private fun applyPageDrawerInset');
  assert.ok(
    !/translationX/.test(fn),
    '抽屉开合的位移由 applyShift 统一落：这里再写一次 translationX 会和它抢同一个属性，'
      + '表现为抽屉拖到一半正文跳一下',
  );
  assert.match(
    fn,
    /applyContentInset\(wv, railPx\(\), Math\.round\(drawerCss \* density\)\)/,
    '抽屉开着时要把抽屉的 CSS 宽也扣掉，页面才会重排成更窄的可用宽度',
  );
});
