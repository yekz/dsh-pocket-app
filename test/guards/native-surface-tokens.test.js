import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

/**
 * 表面色阶的单源守卫。
 *
 * 一次用户在真机上提的问题：日间主题里输入框、用户气泡、卡片、代码块各用了
 * 四五种不同的灰，颜色挤在 4 个色阶内、色相还在中性/偏粉/偏暖之间漂，
 * 看起来既分不出层级，也像网页套壳。
 *
 * 收口方式：表面只留四档（paper / panel / inset / hover）加两档描边，
 * 全部定义在 Theme.kt 的 Palette 里；取值必须等于 design/app-design/tokens.css
 * 的同一档。别处不再允许手写灰色字面量或半透明叠色。
 */

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');

const NATIVE = 'app/src-tauri/android/native/';
const THEME = `${NATIVE}Theme.kt`;

/** 设计文件里的底色以 --surface-1/2/3 为准，别名块把它们映射成 --card/--inset/--hover。 */
const SURFACE_TOKENS = [
  ['paper', '--bg'],
  ['panel', '--surface-1'],
  ['inset', '--surface-2'],
  ['hover', '--surface-3'],
  ['line', '--border'],
  ['lineStrong', '--border-2'],
];

function block(css, selector) {
  const at = css.indexOf(selector);
  assert.ok(at >= 0, `tokens.css 里找不到 ${selector} 块`);
  const open = css.indexOf('{', at);
  const close = css.indexOf('\n}', open);
  return css.slice(open + 1, close);
}

function declarations(text) {
  const map = new Map();
  for (const m of text.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) map.set(m[1], m[2].trim());
  return map;
}

/** 顺着 var(--x) 与 rgba() 解析到最终取值。设计文件与 Theme.kt 同值时才算单源。 */
function resolve(map, name, depth = 0) {
  assert.ok(depth < 8, `token ${name} 的 var() 链过深`);
  const raw = map.get(name);
  assert.ok(raw, `tokens.css 缺少 --${name}`);
  const alias = raw.match(/^var\(--([\w-]+)\)$/);
  if (alias) return resolve(map, alias[1], depth + 1);
  return raw.toLowerCase();
}

/** 取 Theme.kt 某个调色板对象里某个字段的字面量，换算成 #rrggbb 或 rgba()。 */
function kotlinColor(paletteName, field) {
  const kt = read(THEME);
  const at = kt.indexOf(`private val ${paletteName} = Palette(`);
  assert.ok(at >= 0, `Theme.kt 里找不到 ${paletteName} 调色板`);
  const body = kt.slice(at, kt.indexOf('\n  )', at));
  const line = body.match(new RegExp(`\\b${field} = (0x[0-9A-Fa-f]+|[\\d]+)`));
  assert.ok(line, `${paletteName} 调色板缺少 ${field}`);
  return argbToCss(Number(line[1]));
}

function argbToCss(argb) {
  const a = (argb >>> 24) & 0xff;
  const r = (argb >>> 16) & 0xff;
  const g = (argb >>> 8) & 0xff;
  const b = argb & 0xff;
  const hex = (v) => v.toString(16).padStart(2, '0');
  if (a === 0xff) return `#${hex(r)}${hex(g)}${hex(b)}`;
  const alpha = Number((a / 255).toFixed(2));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function rgbaOf(css) {
  const m = css.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/);
  if (!m) return null;
  return {
    r: Number(m[1]), g: Number(m[2]), b: Number(m[3]),
    a: m[4] === undefined ? 1 : Number(m[4]),
  };
}

function sameColor(a, b) {
  if (a === b) return true;
  const x = rgbaOf(a);
  const y = rgbaOf(b);
  if (!x || !y) return false;
  // 设计文件写 .09，Theme.kt 写 0x14FFFFFF：alpha 各按自己的精度取整，容差 0.03。
  return x.r === y.r && x.g === y.g && x.b === y.b && Math.abs(x.a - y.a) <= 0.03;
}

const css = read('design/app-design/tokens.css').replaceAll('\r\n', '\n');
const lightMap = declarations(block(css, ':root {'));
const darkMap = declarations(block(css, 'html[data-theme="dark"], [data-theme="dark"] {'));
for (const [k, v] of declarations(block(css, '/* 语义别名 */\n:root, html[data-theme="dark"], [data-theme="dark"] {'))) {
  lightMap.set(k, v);
  darkMap.set(k, v);
}

test('调色板只留四档表面，删掉各自的临时灰', () => {
  const kt = read(THEME);
  const body = kt.slice(kt.indexOf('data class Palette('), kt.indexOf('\n  )', kt.indexOf('data class Palette(')));
  for (const field of ['paper', 'panel', 'inset', 'hover', 'line', 'lineStrong']) {
    assert.match(body, new RegExp(`val ${field}: Int`), `Palette 要有 ${field} 档`);
  }
  for (const gone of ['surface2', 'composerBox', 'composerStroke', 'current', 'inlineCodeBg']) {
    assert.ok(!body.includes(`val ${gone}`), `Palette 不该再有 ${gone}：表面只认四档`);
  }
});

test('日间四档取值与 tokens.css 同一档', () => {
  for (const [field, token] of SURFACE_TOKENS) {
    const want = resolve(lightMap, token.slice(2));
    const got = kotlinColor('light', field);
    assert.ok(sameColor(got, want), `日间 ${field} 是 ${got}，tokens.css ${token} 是 ${want}`);
  }
});

test('深色四档取值与 tokens.css 同一档', () => {
  for (const [field, token] of SURFACE_TOKENS) {
    const want = resolve(darkMap, token.slice(2));
    const got = kotlinColor('dark', field);
    assert.ok(sameColor(got, want), `深色 ${field} 是 ${got}，tokens.css ${token} 是 ${want}`);
  }
});

test('档位之间拉开到能看出层级', () => {
  // 两档亮度差低于 0.02（sRGB 相对亮度）在屏幕上就分不出来，等于又回到一片灰。
  const lum = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    const ch = [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff].map((v) => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const levels = ['paper', 'panel', 'inset', 'hover'].map((f) => lum(kotlinColor('light', f)));
  for (let i = 1; i < levels.length; i++) {
    const gap = levels[i - 1] - levels[i];
    assert.ok(gap >= 0.02, `第 ${i} 档与上一档只差 ${gap.toFixed(3)}，屏幕上分不出`);
  }
});

test('卡片类表面用 Theme.card 画，不再各自手拼底色与描边', () => {
  const sv = read(`${NATIVE}NativeChatView.kt`);
  const md = read(`${NATIVE}Markdown.kt`);
  assert.match(sv, /Theme\.card\(activity, palette\.inset, Theme\.dp\(activity, 16f\)\.toFloat\(\), palette\.line\)/,
    '用户气泡用 Theme.card：inset 底 + 发丝描边 + 顶部内高光');
  // 输入卡是唯一例外：它与上方总结条拼成一整块，外圈描边会画成第二层框。
  assert.match(sv, /Theme\.rounded\(palette\.panel, Theme\.dp\(activity, COMPOSER_RADIUS_DP\)\.toFloat\(\)\)/,
    '输入框只画 panel 底，不套描边');
  assert.match(md, /Theme\.card\(context, palette\.inset, dp\(context, CODE_RADIUS_DP\)\.toFloat\(\), palette\.line\)/,
    '代码卡用 Theme.card');
  assert.match(md, /Theme\.card\(context, palette\.inset, dp\(context, TABLE_RADIUS_DP\)\.toFloat\(\), palette\.line\)/,
    '表格用 Theme.card，圆角与代码卡同族');
});

test('Theme.kt 之外不写灰色字面量', () => {
  // BrandMarks 是品牌 SVG 的路径色，NativeChatSheets 的 scrim 是黑色遮罩，都不算表面色。
  const allow = new Set(['Theme.kt', 'BrandMarks.kt', 'BrandMark.kt']);
  const offenders = [];
  for (const name of readdirSync(new URL(NATIVE, root))) {
    if (!name.endsWith('.kt') || allow.has(name)) continue;
    const src = read(`${NATIVE}${name}`);
    for (const m of src.matchAll(/0x([0-9A-Fa-f]{8})\b/g)) {
      const argb = Number(`0x${m[1]}`);
      const a = (argb >>> 24) & 0xff;
      const r = (argb >>> 16) & 0xff;
      const g = (argb >>> 8) & 0xff;
      const b = argb & 0xff;
      if (a !== 0xff) continue;              // 半透明遮罩与叠加层不在此列
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      if (max - min > 10) continue;          // 有彩色相的字面量不是表面灰
      if (max === 0 || min === 255) continue; // 纯黑纯白不是「灰」
      const line = src.slice(0, m.index).split('\n').length;
      offenders.push(`${name}:${line} 0x${m[1]}`);
    }
  }
  assert.deepEqual(offenders, [], '灰色表面只从 Palette 取，不要在调用点手写色号');
});

test('输入框收起时改圆角仍能改到 LayerDrawable', () => {
  const sv = read(`${NATIVE}NativeChatView.kt`);
  assert.match(sv, /Theme\.setRadii\(\s*composerBox\.background,/,
    'card() 返回 LayerDrawable，直接 cast GradientDrawable 会静默失效');
  assert.match(read(THEME), /is LayerDrawable -> for \(i in 0 until drawable\.numberOfLayers\)/,
    'Theme.setRadii 要逐层下发圆角');
});
