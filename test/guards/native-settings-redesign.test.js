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

test('电脑卡片有平台图标与浅色描边', () => {
  assert.match(settings, /Glyphs\.Platform\(/, '平台图标来自共用的 Glyphs');
  assert.match(settings, /Theme\.rounded\(p\.surface, dp\(14f\)/, '卡片底色与圆角跟着主题走');
});

test('缓存弹窗删掉两句说明，清理键用主题色胶囊', () => {
  assert.doesNotMatch(dialog, /按电脑分开显示/, '弹窗不再解释分组');
  assert.doesNotMatch(dialog, /清理只删手机本地副本/, '弹窗不再解释清理边界');
  assert.match(dialog, /Theme\.rounded\(p\.clayWash/, '清理键用主题色淡底');
});
