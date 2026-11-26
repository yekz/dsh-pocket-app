// 加号面板顶部三按钮：三个入口从静态行改为等宽大按钮，各带一枚自绘图标。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');

const chat = read('app/src-tauri/android/native/NativeChatView.kt');
const panel = read('app/src-tauri/android/native/NativeInlinePanel.kt');
const glyphs = read('app/src-tauri/android/native/Glyphs.kt');

test('三个图标是自绘 Path24，不做字符图标', () => {
  assert.match(glyphs, /class Photo\s*\([^)]*\)\s*:\s*Path24\(/, '图片图标');
  assert.match(glyphs, /class Camera\s*\([^)]*\)\s*:\s*Path24\(/, '相机图标');
  assert.match(glyphs, /class AttachFile\s*\([^)]*\)\s*:\s*Path24\(/, '文件图标');
});

test('面板配置支持顶部动作行，按钮等宽占满宽度', () => {
  assert.match(panel, /data class TopAction\(/, '顶部动作有独立配置类型');
  assert.match(panel, /topActions:\s*List<TopAction>/, 'PanelConfig 带顶部动作');
  assert.match(panel, /fun buildTopActions\(/, '有顶部动作行的构造函数');
  const body = panel.slice(panel.indexOf('private fun buildTopActions('), panel.indexOf('private fun buildSearch('));
  assert.match(body, /LinearLayout\.LayoutParams\(0,[\s\S]{0,80}1f\)/, '三颗按钮用 weight 等宽');
  assert.match(body, /Glyphs\.Photo\(/, '图片图标接线');
  assert.match(body, /Glyphs\.Camera\(/, '相机图标接线');
  assert.match(body, /Glyphs\.AttachFile\(/, '文件图标接线');
});

test('三按钮画在外壳底部，不跟列表一起滚', () => {
  const card = panel.slice(panel.indexOf('private fun buildCard('), panel.indexOf('fun updateGroups('));
  assert.doesNotMatch(card, /buildTopActions\(/, '按钮不画在滚动卡片里');
  const show = panel.slice(panel.indexOf('fun show('), panel.indexOf('/**\n   * 按当前内容定高'));
  assert.match(show, /buildTopActions\(config\)/, '按钮在外壳底部构造');
});

test('加号面板用三按钮替换图片 / 拍照 / 文件的静态行，点击仍走原入口', () => {
  const start = chat.indexOf('private fun openAttachSheet(');
  const fn = chat.slice(start, chat.indexOf('private fun fetchAttachCatalogs(', start));
  assert.match(fn, /topActions\s*=\s*listOf\(/, '三个入口改为顶部动作');
  assert.match(fn, /"图片"[\s\S]{0,300}pickPhoto/, '图片仍调相册');
  assert.match(fn, /"拍照"[\s\S]{0,200}launchCamera/, '拍照仍调相机');
  assert.match(fn, /"文件"[\s\S]{0,300}pickFile/, '文件仍调文件选择器');
  assert.doesNotMatch(fn, /NativeInlinePanel\.Row\(\s*"图片"/, '图片不再是列表行');
  assert.doesNotMatch(fn, /NativeInlinePanel\.Row\("拍照"/, '拍照不再是列表行');
  assert.doesNotMatch(fn, /NativeInlinePanel\.Row\("添加文件"/, '文件不再是列表行');
});
