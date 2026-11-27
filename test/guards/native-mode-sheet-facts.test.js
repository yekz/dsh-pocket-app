// 模式弹窗与排队坞的四项体验守卫：
// ① 模式只在新建会话时可点，会话开始后不能改；
// ② 模式说明文字完整显示，不一行省略；
// ③ 弹窗滚到底部留边距，最后一行不贴边；
// ④ 排队坞压到输入框高度，两端半圆弧。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const chat = read('app/src-tauri/android/native/NativeChatView.kt');
const panel = read('app/src-tauri/android/native/NativeInlinePanel.kt');
const dock = read('app/src-tauri/android/native/QueueDockView.kt');

test('模式芯片只在没有轮次的新会话可点，老会话点了也不弹', () => {
  assert.match(chat, /private val sessionCanChangeMode: Boolean/, '要有新会话判据');
  const chip = chat.slice(chat.indexOf('modeChip = Theme.text('), chat.indexOf('modeChip = Theme.text(') + 700);
  assert.match(chip, /setOnClickListener \{ if \(sessionCanChangeMode\) openModeSheet\(\) \}/,
    '会话中不能点开模式弹窗');
  const open = chat.slice(chat.indexOf('private fun openModeSheet('), chat.indexOf('private fun openModeSheet(') + 300);
  assert.match(open, /if \(!sessionCanChangeMode\) return/, '老会话从入口也拦住');
});

test('模式说明文字完整显示，不再一行省略', () => {
  const buildStart = panel.indexOf('private fun buildRow(');
  const build = panel.slice(buildStart, buildStart + 4200);
  const subStart = build.indexOf('if (!row.sub.isNullOrEmpty())');
  assert.notEqual(subStart, -1, '要找得到说明文字块');
  const sub = build.slice(subStart, subStart + 400);
  assert.match(sub, /Theme\.text\(activity, 11f, palette\.muted\)/, '说明文字有独立视图');
  assert.doesNotMatch(sub, /maxLines\s*=\s*1/, '说明文字不能截断成一行');
  assert.doesNotMatch(sub, /ellipsize\s*=/, '说明文字不能省略号');
});

test('弹窗列表滚到底部留边距，最后一行不贴面板边', () => {
  assert.match(panel, /DOCK_PAD_DP\s*=\s*8f/, '四边留白常量');
  const body = panel.slice(panel.indexOf('container.paint()'), panel.indexOf('root.addView(container.scrim'));
  assert.match(
    body,
    /sheet\.setPadding\(\s*Theme\.dp\(activity, DOCK_PAD_DP\)\s*,\s*0f?\s*,\s*Theme\.dp\(activity, DOCK_PAD_DP\)\s*,\s*Theme\.dp\(activity, DOCK_PAD_DP\)\s*,?\s*\)/,
    '外壳左右与底部 8dp，顶部由共享抓手占位',
  );
  assert.doesNotMatch(body, /grab\.visibility = View\.GONE/, '共用外壳保留把手');
});

test('排队坞收起态与输入框同高，两端半圆弧', () => {
  assert.match(dock, /DOCK_HEIGHT_DP\s*=\s*42f/, '与输入框收起态同高');
  assert.match(dock, /DOCK_RADIUS_DP\s*=\s*21f/, '两端半圆弧半径取高度一半');
  const init = dock.slice(dock.indexOf('init {'), dock.indexOf('list = LinearLayout'));
  assert.match(init, /Theme\.rounded\(palette\.surface2, Theme\.dp\(activity, DOCK_RADIUS_DP\)\.toFloat\(\)\)/, '圆角用常量');
  assert.match(init, /addView\(header,[\s\S]{0,160}DOCK_HEIGHT_DP - 8f\)/, '页眉高度扣掉上下 4dp padding 后正好等于坞高');
});

test('排队坞单行总高 42 dp：行高 = 坞高 - 上下 4 dp', () => {
  const outer = dock.slice(dock.indexOf('init {'), dock.indexOf('header = LinearLayout'));
  assert.match(outer, /setPadding\(Theme\.dp\(activity, 8f\), Theme\.dp\(activity, 4f\), Theme\.dp\(activity, 6f\), Theme\.dp\(activity, 4f\)\)/,
    '坞上下各 4 dp，不能靠压缩外边距凑高度');
  const row = dock.slice(dock.indexOf('private fun buildRow('), dock.indexOf('for (image in row.images)'));
  assert.match(row, /minimumHeight = Theme\.dp\(activity, DOCK_HEIGHT_DP - 8f\)/, '行高 34 dp，加坞上下 4 dp 才等于 42 dp');
  assert.match(row, /setPadding\(0, Theme\.dp\(activity, 1f\), 0, Theme\.dp\(activity, 1f\)\)/,
    '行内上下各 1 dp，32 dp 按钮刚好撑到 34 dp');
});
