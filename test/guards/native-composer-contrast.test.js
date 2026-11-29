// 原生输入区表面档位守卫：底色取 panel 一档，边界由 Theme.card 的 1dp line 描边
// 与顶部内高光一次画完；表面只认 paper / panel / inset / hover 四档。
import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

const theme = readNative('Theme.kt');
const chat = readNative('NativeChatView.kt');
const all = nativeSource();

/** 截出 Palette data class 的字段清单。 */
function paletteFields() {
  const start = theme.indexOf('data class Palette(');
  assert.ok(start >= 0, 'Theme.kt 必须有 Palette');
  const open = theme.indexOf('(', start);
  let depth = 0;
  for (let i = open; i < theme.length; i += 1) {
    if (theme[i] === '(') depth += 1;
    else if (theme[i] === ')') {
      depth -= 1;
      if (depth === 0) return theme.slice(open, i + 1);
    }
  }
  throw new Error('Palette 没有闭合');
}

/** WCAG 相对亮度与对比度。 */
function lum(hex) {
  const h = hex.replace('#', '');
  const c = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const f = (x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = c.map(f);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
function hexOf(text, key) {
  const m = new RegExp(key + '\\s*=\\s*0xFF([0-9A-Fa-f]{6})').exec(text);
  assert.ok(m, '找不到颜色字段：' + key);
  return '#' + m[1];
}
/** 截出 light / dark 两个 Palette 实例块。 */
function paletteBlock(name) {
  const start = theme.indexOf('private val ' + name + ' = Palette(');
  assert.ok(start >= 0, '找不到调色板：' + name);
  const open = theme.indexOf('(', start);
  let depth = 0;
  for (let i = open; i < theme.length; i += 1) {
    if (theme[i] === '(') depth += 1;
    else if (theme[i] === ')') {
      depth -= 1;
      if (depth === 0) return theme.slice(open, i + 1);
    }
  }
  throw new Error(name + ' 没有闭合');
}

/** 截出输入框外壳的构造段：从外壳 LinearLayout 到 composerBox 赋值。 */
function composerBlock() {
  const anchor = chat.indexOf('composerRoot = composer');
  assert.ok(anchor >= 0, '找不到输入区构造锚点');
  const start = chat.indexOf('val box = LinearLayout(activity).apply {', anchor);
  assert.ok(start >= 0, '找不到输入框外壳构造');
  const next = chat.indexOf('composerBox = box', start);
  assert.ok(next > start, '找不到输入框外壳赋值');
  return chat.slice(start, next);
}

test('调色板表面只有 paper / panel / inset / hover 四档，输入框用 panel 底与 line 描边', () => {
  const fields = paletteFields();
  for (const field of ['paper', 'panel', 'inset', 'hover']) {
    assert.match(fields, new RegExp(`val ${field}: Int`), `表面档位要有 ${field}`);
  }
  for (const gone of ['surface2', 'composerBox', 'composerStroke', 'current']) {
    assert.doesNotMatch(fields, new RegExp(`val ${gone}: Int`),
      `表面只认四档，不该再有 ${gone} 这一档`);
  }
  assert.match(
    composerBlock(),
    /Theme\.card\(activity, palette\.panel, Theme\.dp\(activity, COMPOSER_RADIUS_DP\)\.toFloat\(\), palette\.line\)/,
    '输入框用 Theme.card：panel 底 + line 描边',
  );
});

test('输入框底色只比纸面深一档，边界交给 1dp 发丝描边', () => {
  const gap = contrast(hexOf(paletteBlock('light'), 'panel'), hexOf(paletteBlock('light'), 'paper'));
  assert.ok(gap > 1.02 && gap < 1.15,
    `日间 panel 对 paper ${gap.toFixed(2)}:1，应只差一档：太近看不见，太高就成了硬底`);
  // 描边由 Theme.card 默认 1dp 给出，调用方不再自己选粗细。
  assert.match(
    theme,
    /fun card\(context: Context, fill: Int, radiusPx: Float, stroke: Int, strokeDp: Float = 1f\)/,
    'Theme.card 默认 1dp 描边',
  );
  assert.match(theme, /rounded\(fill, radiusPx, stroke, strokePx\)/, '底色与描边在同一张底图里画');
});

test('输入框外壳由 Theme.card 画底，不叠 elevation 灰影', () => {
  const block = composerBlock();
  assert.match(block, /Theme\.card\(activity, palette\.panel,/, '底色与描边一起画在输入框外壳上');
  assert.doesNotMatch(block, /Theme\.rounded\(/, '不能在 card 之外再手拼一层底');
  assert.doesNotMatch(block, /elevation\s*=\s*Theme\.dp\(/, '不画 elevation 灰影');
  assert.doesNotMatch(block, /palette\.(composerBox|composerStroke)/, '不再有输入框专用色');
});

test('原有输入框交互守卫不回归', () => {
  assert.ok(all.length > 0 && typeof all === 'string', '源码助手仍能读到 native 源码');
  assert.match(chat, /composerExpanded/, '收起/展开逻辑仍在');
  assert.match(chat, /setTextColor\(palette\.ink\)/, '输入文字色仍取 ink');
});
