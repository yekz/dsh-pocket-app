// 设置页与清缓存弹窗的落地守卫。
// 钉住新排版的关键结构，避免后续改动把两屏悄悄退回旧样式。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const settings = readNative('SettingsView.kt');
const dialog = readNative('ClearCacheDialog.kt');

test('设置页用「我的电脑」标题与台数徽标', () => {
  assert.match(settings, /"我的电脑"/, '要有大字标题');
  assert.match(settings, /pageCount\.text/, '台数要跟着机器列表变');
  assert.match(settings, / 台"/, '台数徽标要有单位');
});

test('设置项分成「应用」与「安全与诊断」两组卡片', () => {
  assert.match(settings, /groupLabel\("应用"\)/, '第一组标题');
  assert.match(settings, /groupLabel\("安全与诊断"\)/, '第二组标题');
  assert.match(settings, /sectionCard\(/, '两组共用同一张卡片外壳');
});

test('电脑卡片有平台图标、无背景框', () => {
  assert.match(settings, /Glyphs\.Platform\(/, '平台图标来自共用的 Glyphs');
  assert.match(settings, /Theme\.rounded\(p\.paper, dp\(14f\)/, '卡片底色与圆角跟着主题走');
  assert.doesNotMatch(settings, /val tile = FrameLayout/, '平台图标不要背景框');
});

test('设置区平铺进滚动内容，不再固定在屏幕底部', () => {
  assert.match(settings, /pageContent\.addView\(\s*footer/, '设置区要放进同一个滚动区');
  assert.doesNotMatch(settings, /column\.addView\(footer/, '固定底栏会切断第二张电脑卡');
});

test('页面内容保留左右边距，inset 不再把边距清零', () => {
  assert.match(settings, /pageContent\.setPadding\(dp\(14f\), dp\(10f\), dp\(14f\)/, '滚动内容左右各留 14dp');
  assert.match(settings, /footer\.setPadding\(0, dp\(4f\), 0, 0\)/, '设置区不再重复做水平内边距');
});

test('线路地址只显示一行，行高压到 36dp', () => {
  const at = settings.indexOf('private fun lineRow(');
  const body = settings.slice(at, settings.indexOf('\n  }', at));
  assert.match(body, /maxLines = 1/, '长地址截断为一行，卡片才不会被撑高');
  assert.match(body, /minimumHeight = dp\(36f\)/, '线路行不要再占 44dp');
});

test('设置行回到 48dp 的紧凑高度', () => {
  const at = settings.indexOf('private fun settingRow(');
  const body = settings.slice(at, settings.indexOf('\n  }', at));
  assert.match(body, /minimumHeight = dp\(48f\)/, '设置行不要占 56dp');
});

test('缓存弹窗的清理键是文字按钮，不是紫色胶囊', () => {
  const at = dialog.indexOf('private fun cacheRow(');
  const body = dialog.slice(at, dialog.indexOf('\n  }', at));
  assert.doesNotMatch(body, /Theme\.rounded\(p\.clayWash/, '清理键不要背景框');
  assert.match(body, /minimumHeight = dp\(36f\)/, '缓存行回到紧凑高度');
});

test('缓存弹窗的四类行之间有细分隔线', () => {
  const at = dialog.indexOf('private fun groupCard(');
  const body = dialog.slice(at, dialog.indexOf('\n  }', at));
  assert.match(body, /if \(index > 0\) card\.addView\(divider\(\)\)/, '相邻缓存行之间要有一条细线');
});

test('缓存弹窗高度按内容收缩，上限 70% 屏高', () => {
  assert.match(dialog, /heightPixels \* 0\.70f/, '内容超高时封顶');
  assert.match(dialog, /val target = minOf\(desired, cap\)/, '内容少时弹窗跟着收缩');
});

test('缓存弹窗删掉两句说明', () => {
  assert.doesNotMatch(dialog, /按电脑分开显示/, '弹窗不再解释分组');
  assert.doesNotMatch(dialog, /清理只删手机本地副本/, '弹窗不再解释清理边界');
});
