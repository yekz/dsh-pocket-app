// 工具标题与输出左对齐：标题左沿=图标框+标签间距，必须等于明细缩进。
// 设计稿 app.css 的 .icon-16(16px) + gap:6px = .act-detail padding-left:22px。
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');
const view = readNative('NativeChatView.kt');
const css = read('design/app-design/archive/native-chat/app.css');

const number = (pattern, source, label) => {
  const match = source.match(pattern);
  assert.ok(match, '找不到读数：' + label);
  return Number(match[1]);
};

const iconDp = number(/ROW_ICON_DP\s*=\s*([\d.]+)f/, view, 'ROW_ICON_DP');
const insetDp = number(/DETAIL_INSET_DP\s*=\s*([\d.]+)f/, view, 'DETAIL_INSET_DP');
const addRowStart = view.indexOf('private fun addRow(');
const labelBlock = view.slice(view.indexOf('val labelView =', addRowStart), view.indexOf('rowView.addView(pulseDot', addRowStart));
const labelGapDp = number(/marginStart = Theme\.dp\(activity, ([\d.]+)f\)/, labelBlock, '标签间距');

const iconPx = number(/\.icon-16\s*\{[^}]*width:\s*([\d.]+)px/, css, '设计稿图标边长');
const detailPx = number(/\.act-detail\s*\{[^}]*padding:[^;]*?([\d.]+)px\s*;/, css, '设计稿明细缩进');
const cssGapPx = number(/\.act-row\s*\{[^}]*gap:\s*([\d.]+)px/, css, '设计稿行内间距');

test('工具标题左沿与明细缩进同轨', () => {
  assert.equal(iconDp + labelGapDp, insetDp,
    `标题左沿 ${iconDp}+${labelGapDp}dp 必须等于明细缩进 ${insetDp}dp，否则工具输出比标题右偏`);
});

test('Kotlin 图标框与标签间距照抄设计稿', () => {
  assert.equal(iconDp, iconPx, '图标框与设计稿 .icon-16 同宽');
  assert.equal(labelGapDp, cssGapPx, '标签间距与设计稿 .act-row gap 同宽');
  assert.equal(insetDp, detailPx, '明细缩进与设计稿 .act-detail padding-left 同宽');
});

// 常量相等不等于像素相等：Path24.onMeasure 强制用自己的 size，直接塞进 16dp 的
// LayoutParams 会被压回 11dp，标签实际从 17dp 起，卡片底色从 22dp 起，左沿差 5dp。
test('自绘图标套固定 16dp 槽，标签左沿真的落在明细缩进上', () => {
  const addRow = view.slice(view.indexOf('private fun addRow('), view.indexOf('private fun markRowRunning('));
  assert.match(addRow, /val iconSlot = FrameLayout\(activity\)/, '图标要套固定尺寸的槽');
  assert.match(addRow, /rowView\.addView\(iconSlot,[\s\S]{0,160}?ROW_ICON_DP/, '槽宽必须取 ROW_ICON_DP');
  assert.doesNotMatch(addRow, /rowView\.addView\(icon,/, '不能把自绘图标直接塞进 LayoutParams');
});
