// 总结卡产物行的查看/下载按钮不要边框与固定高度：截图里两个圆角块把行高撑大。
// 修法：去掉背景、固定 30dp 高度与内边距，改成纯文字按钮 + 可点区靠文字行高。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const chat = readNative('NativeChatView.kt');

function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数：' + signature);
  const open = source.indexOf('{', start + signature.length);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error('函数没有闭合：' + signature);
}

test('查看/下载按钮无背景无圆角框', () => {
  const card = bodyOf(chat, 'internal fun renderRoundSummary(');
  for (const label of ['查看', '下载']) {
    const idx = card.indexOf('text = "' + label + '"');
    assert.ok(idx >= 0, '找不到按钮：' + label);
    const btn = card.slice(idx - 120, idx + 700);
    assert.doesNotMatch(btn, /background\s*=\s*Theme\.rounded/, label + ' 不应有圆角背景');
    assert.doesNotMatch(btn, /setPadding\(/, label + ' 不应有内边距');
  }
});

test('按钮不再固定 30dp 高度，行高由文字决定', () => {
  const card = bodyOf(chat, 'internal fun renderRoundSummary(');
  const idx = card.indexOf('text = "查看"');
  const btn = card.slice(idx, idx + 900);
  assert.doesNotMatch(btn, /ROUND_SUMMARY_BTN_DP/, '按钮布局不应写死高度');
  // 点击区仍有最小高度，但比 30dp 小（文字 10sp + 上下各 2dp ≈ 18dp）。
  assert.match(chat, /ROUND_SUMMARY_ACT_DP\s*=\s*(1[0-9]|2[0-6])f/, '要有更小的点击区常量');
});

test('产物行不再统一加上下 padding，行距压紧', () => {
  const card = bodyOf(chat, 'internal fun renderRoundSummary(');
  const rowStart = card.indexOf('val row = LinearLayout(activity).apply {');
  assert.ok(rowStart >= 0, '找不到产物行');
  const row = card.slice(rowStart, rowStart + 500);
  assert.doesNotMatch(row, /setPadding\(0, Theme\.dp\(activity, GAP_XS\)/, '产物行不应再有 4dp 上下 padding');
});

test('查看/下载点击行为仍在', () => {
  const card = bodyOf(chat, 'internal fun renderRoundSummary(');
  assert.match(card, /showArtifactPreview\(/, '查看仍开预览');
  assert.match(card, /downloadArtifact\(/, '下载仍落盘');
});
