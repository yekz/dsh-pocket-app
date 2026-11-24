// 原生输入区「输入框容器 vs 背景」对比度守卫。
// 现状：surface2 与 paper 只差 1.09:1，输入框边界事实上隐形。
// 修法：专用 composerBox 色 + 描边 + 阴影，三个一起上；不全局改 surface2（16 处引用会连带）。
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

test('调色板有专用 composerBox / composerStroke 字段，不动全局 surface2', () => {
  const fields = paletteFields();
  assert.match(fields, /composerBox:/, '要有输入框专用底色');
  assert.match(fields, /composerStroke:/, '要有输入框专用描边色');
  // 全局 surface2 仍保持原值，确保 16 处引用不受影响。
  assert.ok(hexOf(paletteBlock('light'), 'surface2').toUpperCase() === '#F4F2F3', '浅色 surface2 不改');
  assert.ok(hexOf(paletteBlock('dark'), 'surface2').toUpperCase() === '#212121', '深色 surface2 不改');
});

test('输入框描边对背景与容器都 ≥3:1（WCAG 非文本元素门槛）', () => {
  for (const name of ['light', 'dark']) {
    const p = paletteBlock(name);
    const paper = hexOf(p, 'paper');
    const box = hexOf(p, 'composerBox');
    const stroke = hexOf(p, 'composerStroke');
    assert.ok(contrast(stroke, paper) >= 3, `${name}: 描边对背景 ${contrast(stroke, paper).toFixed(2)}:1 应 ≥3`);
    assert.ok(contrast(stroke, box) >= 3, `${name}: 描边对容器 ${contrast(stroke, box).toFixed(2)}:1 应 ≥3`);
    // 容器本身与背景拉开一点（B 方案），但不要求 3:1——描边才是识别边界的主手段。
    assert.ok(contrast(box, paper) >= 1.15, `${name}: 容器对背景 ${contrast(box, paper).toFixed(2)}:1 应比现状更明显`);
  }
});

test('composerBox 加描边 + 阴影，且只作用于输入区', () => {
  // 定位 composerBox 构造段：从 composerBox = LinearLayout 到 composerBox = 赋值结束。
  const anchor = chat.indexOf('composerRoot = composer');
  assert.ok(anchor >= 0, '找不到输入区构造锚点');
  const start = chat.indexOf('val box = LinearLayout(activity).apply {', anchor);
  assert.ok(start >= 0, '找不到 composerBox 构造');
  const next = chat.indexOf('composerBox = box', start);
  assert.ok(next > start, '找不到 composerBox 赋值');
  const block = chat.slice(start, next);
  assert.match(block, /Theme\.rounded\([\s\S]*?palette\.composerBox/, '用专用底色');
  assert.match(block, /palette\.composerStroke/, '带描边');
  assert.match(block, /elevation\s*=\s*Theme\.dp\(/, '带阴影');
  // 旧的无描边写法不能残留。
  assert.doesNotMatch(block, /Theme\.rounded\(palette\.surface2, Theme\.dp\(activity, 18f\)\.toFloat\(\)\)/,
    '旧的无描边输入框不能残留');
});

test('原有输入框交互守卫不回归', () => {
  assert.ok(all.length > 0 && typeof all === 'string', '源码助手仍能读到 native 源码');
  assert.match(chat, /composerExpanded/, '收起/展开逻辑仍在');
  assert.match(chat, /setTextColor\(palette\.ink\)/, '输入文字色仍取 ink');
});
