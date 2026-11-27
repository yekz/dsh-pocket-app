// 原生内联面板的卡片不画 elevation：浅色 sheet 上 elevation 会在圆角外投灰影。
// Kotlin 的实际观感靠模拟器验证；这里钉住「卡片不设 elevation、仍保留圆角与描边」的契约。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const src = readNative('NativeInlinePanel.kt');

const bodyOf = (source, sig) => {
  const s = source.indexOf(sig);
  if (s < 0) return '';
  const e = source.indexOf('\n  }', s);
  return e < 0 ? source.slice(s) : source.slice(s, e);
};

const card = bodyOf(src, 'private fun buildCard(');

test('buildCard 存在，便于定位守卫范围', () => {
  assert.ok(card.length > 0, 'NativeInlinePanel.buildCard 必须存在');
});

test('内层卡片不设 elevation，避免圆角外的灰影', () => {
  assert.doesNotMatch(card, /\belevation\s*=/, '内层卡片不能再设 elevation：浅色 sheet 上会显出一圈灰影');
});

test('内层卡片仍保留圆角纸底与细描边', () => {
  assert.match(card, /background\s*=\s*Theme\.rounded\(palette\.paper,\s*radius,\s*palette\.line,\s*1f\)/,
    '卡片应保留 paper 圆角底 + line 细描边，去掉 elevation 后靠描边分层');
});
