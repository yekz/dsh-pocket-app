// 总结卡产物行的版式：文件名可点预览，下载是图标，三者同排居中。
// 截图曾暴露两处问题：文字按钮的圆角块把行高撑大；按钮文字与文件名、大小不在同一条中线。
// 下载图标的视觉尺寸保持紧凑，但点击区不小于 40dp：18dp 时误触文件名会进预览。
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

function artifactRow() {
  const card = bodyOf(chat, 'internal fun renderRoundSummary(');
  const at = card.indexOf('for (a in data.artifacts)');
  assert.ok(at > 0, '找不到产物行循环');
  return card.slice(at);
}

test('产物行没有文字按钮，也没有圆角块与固定文字按钮高度', () => {
  const row = artifactRow();
  assert.doesNotMatch(row, /text = "查看"|text = "下载"/, '不再画「查看」「下载」文字');
  assert.doesNotMatch(row, /background\s*=\s*Theme\.rounded/, '产物行不画按钮边框');
  assert.doesNotMatch(row, /ROUND_SUMMARY_BTN_DP/, '不写死旧文字按钮高度');
});

test('文件名、大小与下载图标按同一条中线对齐', () => {
  const row = artifactRow();
  assert.match(row, /gravity = Gravity\.CENTER_VERTICAL/, '产物行按中线对齐');
  assert.ok((row.match(/gravity = Gravity\.CENTER_VERTICAL/g) || []).length >= 3,
    '文件名、大小、图标三者各自居中');
  assert.ok((row.match(/includeFontPadding = false/g) || []).length >= 2,
    '两段文字都关掉字体留白，避免基线错开');
});

test('下载图标有独立 tap 区，宽度不小于 40dp，视觉尺寸仍更小', () => {
  const row = artifactRow();
  assert.match(chat, /ROUND_SUMMARY_ACT_W_DP\s*=\s*4[0-8]f/, '点击区宽度至少 40dp，避免误触到文件名进预览');
  assert.match(chat, /ROUND_SUMMARY_ICON_DP\s*=\s*1[0-2]f/, '图标尺寸常量比点击区小');
  const at = row.indexOf('Glyphs.Download(');
  assert.ok(at > 0, '找不到下载图标');
  assert.match(row.slice(at - 200, at + 900), /ROUND_SUMMARY_ACT_W_DP/,
    '图标外层保留点击区，图标本身不撑开行高');
});

test('点击区高度跟随设计稿行高 24dp，不许再撑高产物行', () => {
  const row = artifactRow();
  assert.match(chat, /ROUND_SUMMARY_ACT_H_DP\s*=\s*(1[6-9]|2[0-4])f/,
    '点击区高度不超过 24dp：40dp 方形会把每行行距从 22dp 撑到 44dp');
  const at = row.indexOf('Glyphs.Download(');
  const near = row.slice(at - 200, at + 900);
  assert.match(near, /LinearLayout\.LayoutParams\(\s*Theme\.dp\(activity, ROUND_SUMMARY_ACT_W_DP\),\s*Theme\.dp\(activity, ROUND_SUMMARY_ACT_H_DP\)/,
    '宽用 40dp、高用 24dp 两个常量，不能再拿一个常量定两边');
});

test('产物行行距压到 0，行高只由 24dp 点击区决定', () => {
  const row = artifactRow();
  assert.match(row, /artifactsBox\.addView\(row, lpWrap\(\s*0f\s*\)\)/,
    '产物行之间不额外加行距，否则 24dp 行高又变 28dp');
});

test('产物行不再统一加上下 padding，行距压紧', () => {
  const row = artifactRow();
  assert.doesNotMatch(row, /setPadding\(0, Theme\.dp\(activity, GAP_XS\)/,
    '产物行不应再有 4dp 上下 padding');
});

test('点击行为仍在：文件名开原生查看器，图标落盘', () => {
  const row = artifactRow();
  assert.match(row, /fileName[\s\S]{0,900}setOnClickListener[\s\S]{0,300}shell\.openArtifact\(/,
    '点文件名进原生查看器统一入口');
  assert.doesNotMatch(row, /showArtifactPreview|ARTIFACT_PREVIEW_PATH/, '不再拼 WebView 预览 URL');
  assert.match(row, /Glyphs\.Download[\s\S]{0,900}setOnClickListener[\s\S]{0,300}downloadArtifact\(/,
    '点图标开始下载');
});
