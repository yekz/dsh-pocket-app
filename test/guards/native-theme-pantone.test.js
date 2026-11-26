// 主题预选色：常用色一行 + 29 个潘通年度色网格，标签带年份、英文名与中文名。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');

const prefs = read('app/src-tauri/android/native/ThemeColorPrefs.kt');
const dialog = read('app/src-tauri/android/native/ThemeColorDialog.kt');

test('29 个潘通年度色作为独立预选集，合并进 PRESETS', () => {
  assert.match(prefs, /val PANTONE_PRESETS\s*=\s*listOf\(/, '要有独立潘通色板');
  assert.match(prefs, /val PRESETS\s*=\s*COMMON_PRESETS\s*\+\s*PANTONE_PRESETS/, '合并到统一色板');
  const block = prefs.slice(prefs.indexOf('val PANTONE_PRESETS'), prefs.indexOf('private fun prefs('));
  const years = [...block.matchAll(/"(\d{4}) /g)].map((m) => m[1]);
  assert.equal(years.length, 29, `应有 29 条年度色，实际 ${years.length}`);
  const counts = years.reduce((acc, y) => { acc[y] = (acc[y] || 0) + 1; return acc; }, {});
  assert.equal(counts['2016'], 2, '2016 是双代表色');
  assert.equal(counts['2021'], 2, '2021 是双代表色');
  for (let year = 2000; year <= 2026; year += 1) {
    assert.ok(counts[String(year)] >= 1, `${year} 年必须有年度色`);
  }
});

test('标签写年份 + 英文名 + 中文名', () => {
  for (const label of [
    '2026 Cloud Dancer 云上舞白',
    '2024 Peach Fuzz 柔和桃',
    '2022 Very Peri 长春花蓝',
    '2020 Classic Blue 经典蓝',
    '2016 Serenity 宁静蓝',
    '2000 Cerulean 千禧蓝',
  ]) {
    assert.ok(prefs.includes(label), `缺少标签 ${label}`);
  }
});

test('弹窗把潘通色画成网格，常用色仍在第一行', () => {
  assert.match(dialog, /潘通年度色/, '要有潘通分组标题');
  assert.doesNotMatch(dialog, /选一个预设色，或填十六进制色值/, '标题下不再重复说明');
  assert.doesNotMatch(dialog, /sectionLabel\("常用"\)/, '常用不再单独占一行标题');
  assert.match(dialog, /PANTONE_COLUMNS\s*=\s*2/, '网格两列，标签能读全');
  const common = dialog.slice(dialog.indexOf('private fun buildCommonRow('), dialog.indexOf('/** 29 条年度色'));
  assert.equal((common.match(/orientation = LinearLayout\.HORIZONTAL/g) || []).length, 2, '行与色块都横向，颜色和文字并排');
  assert.match(common, /addView\(cell, LinearLayout\.LayoutParams\(\s*ViewGroup\.LayoutParams\.WRAP_CONTENT/, '常用色左对齐，不拉伸');
  assert.match(dialog, /ThemeColorPrefs\.COMMON_PRESETS/, '常用色单独一行');
  assert.match(dialog, /ThemeColorPrefs\.PANTONE_PRESETS/, '潘通色用网格');
  assert.match(dialog, /ScrollView\(/, '外层可滚动');
  assert.match(dialog, /selectSwatch\([^)]*swatch\.hex\)/, '点色块走统一选中入口');
  assert.match(dialog, /input\.setText\(hex\)/, '选中入口把 HEX 填进输入框');
});
