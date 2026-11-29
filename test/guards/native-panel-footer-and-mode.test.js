// 加号面板底部固定三按钮、标准模式隐藏模式 chip、命令点击只填输入框。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');

const panel = read('app/src-tauri/android/native/NativeInlinePanel.kt');
const chat = read('app/src-tauri/android/native/NativeChatView.kt');

test('三按钮作为外壳底部固定 footer，不跟着列表滚', () => {
  const buildCard = panel.slice(panel.indexOf('private fun buildCard('), panel.indexOf('fun updateGroups('));
  assert.doesNotMatch(buildCard, /buildTopActions\(/, '按钮不能画在滚动卡片里');
  const show = panel.slice(panel.indexOf('fun show('), panel.indexOf('/**\n   * 按当前内容定高'));
  assert.match(show, /container\.sheet\.addView\(actions/, '按钮挂到外壳 scroller 之后');
  assert.match(show, /buildTopActions\(config\)/, '用同一份三按钮构造');
  const layout = panel.slice(panel.indexOf('private fun layoutSheet('), panel.indexOf('private fun buildCard('));
  assert.match(layout, /footerH/, '高度计算计入 footer');
});

test('标准模式隐藏模式 chip，新会话例外常显', () => {
  assert.match(chat, /private fun syncModeChip\(/, '模式 chip 有统一重算入口');
  assert.match(chat, /modeChipLabel == "标准" && !sessionCanChangeMode/, '已开始会话才藏标准模式');
  assert.match(chat, /modeChip\.visibility = if/, '按模式设置显隐');
  assert.doesNotMatch(chat, /modeChip\.text = if \(name\.isEmpty\(\)\)/, '旧的直接赋值已收口');
});

test('点命令只填输入框并展开，不回填面板搜索框', () => {
  const body = chat.slice(chat.indexOf('private fun insertSlash('), chat.indexOf('/** 权限预设档位'));
  const dedupeAt = body.indexOf('lastCommandQuery = next.trimEnd()');
  const setAt = body.indexOf('input.setText(next)');
  assert.ok(dedupeAt > -1 && setAt > dedupeAt, '去重键必须先于 setText，阻止 watcher 重弹面板');
  assert.match(body, /expandComposer\(\)/, '点击后展开输入框');
});
