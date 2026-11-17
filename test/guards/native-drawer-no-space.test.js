// 原生壳接管抽屉时，注入到 DSH 远程页的那一套「让位」必须全部停掉。
//
// 真机现象（0.3.119，横屏）：屏幕最左约 320 CSS px 纯空白、页面整体右移。
// 空白宽度恰好等于页面自己的抽屉宽度 --pd-w，根因是页面立面在横屏把
// html 标成 pd-dock，并给页面骨架垫了 padding-left:var(--pd-w)；而原生壳
// 已经把 #__pocket_drawer 藏掉、另画一个覆盖式抽屉，那条内边距就纯剩空白，
// 且原生壳开关抽屉只调 __pocketDrawer.sync()，不摘 pd-dock，空白永久留着。
//
// 判据：移动端 CSS 必须把让位归零、页面侧不再加 pd-dock、壳在两种方向都打
// data-pocket-native 标记（页面据此识别「原生接管」）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const shell = readFileSync(new URL('../../app/src-tauri/android/native/NativeShell.kt', import.meta.url), 'utf8');
const rust = readFileSync(new URL('../../app/src-tauri/src/lib.rs', import.meta.url), 'utf8');

/** 取出从 name 开始到下一个同缩进 `}` 的源码片段。 */
function body(name) {
  const at = shell.indexOf(name);
  assert.ok(at >= 0, `NativeShell.kt 里找不到 ${name}`);
  const end = shell.indexOf('\n  }', at);
  assert.ok(end > at, `${name} 的函数体没有找到结尾`);
  return shell.slice(at, end);
}

const nativeShellCss = () => {
  const at = rust.indexOf('const NATIVE_SHELL_CSS: &str = r#"');
  assert.ok(at >= 0, 'lib.rs 里找不到 NATIVE_SHELL_CSS 的移动端分支');
  const end = rust.indexOf('"#;', at);
  return rust.slice(at, end);
};

test('移动端原生壳把页面骨架的抽屉让位归零', () => {
  const css = nativeShellCss();
  const hit = css.includes('html.pd-dock [data-mobile-nav="frame"]')
    || css.includes('html.pd-dock *:has(> [data-shell-overlay])');
  assert.ok(hit, '移动端 CSS 必须覆盖页面立面的 pd-dock 让位规则，否则左侧留出 --pd-w 宽的白条');
  assert.ok(
    /pd-dock[^{]*\{[^}]*padding-left:\s*0\s*!important/.test(css),
    '原生壳下页面骨架不许留左边距：padding-left 必须归零',
  );
});

test('页面立面不再给原生接管的情形加停靠类', () => {
  assert.ok(
    /function nativeShell\(\)[\s\S]{0,200}data-pocket-native/.test(rust),
    '页面需要能认出「原生壳接管」，判据是壳打的 data-pocket-native 标记',
  );
  assert.ok(
    /docked = isLand\(\)\s*&&\s*!nativeShell\(\)/.test(rust),
    '横屏停靠只属于网页版：原生壳接管时不许加 pd-dock',
  );
});

test('原生壳同步抽屉状态时顺手摘掉遗留的停靠/推送类', () => {
  assert.ok(
    /sync: function \(open\) \{[\s\S]{0,320}classList\.remove\('pd-dock'\)/.test(rust),
    '__pocketDrawer.sync 是原生壳唯一的回调入口，必须在这里清掉 pd-dock，否则空白留到下次转屏',
  );
});

test('竖屏也保留 data-pocket-native 标记', () => {
  const fn = body('private fun applyContentInset(');
  assert.ok(fn.includes("setAttribute('data-pocket-native', '1')"), '横屏分支要打标记');
  assert.ok(
    !fn.includes("removeAttribute('data-pocket-native')"),
    '竖屏不许摘掉 data-pocket-native：它是「原生接管」标记，不是「横屏」标记',
  );
});

