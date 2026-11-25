// 加号面板与权限按钮接线守卫：去掉占位 Toast，走真实能力端点。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const chat = nativeSource();
const bodyOf = (src, sig) => {
  const s = src.indexOf(sig);
  if (s < 0) return '';
  const e = src.indexOf('\n  }', s);
  return e < 0 ? src.slice(s) : src.slice(s, e);
};

test('权限按钮不再弹占位 Toast', () => {
  assert.doesNotMatch(chat, /权限设置待接入/, '不得再留「权限设置待接入」占位');
  const init = chat.slice(chat.indexOf('val bar = LinearLayout(activity)'), chat.indexOf('bar.addView(View(activity)'));
  assert.ok(init.includes('openPermissionSheet()'), '盾牌点击要调 openPermissionSheet');
});

test('权限弹层走 commands.execute /permission，危险档二次确认', () => {
  const start = chat.indexOf('private val permissionPresets');
  const end = chat.indexOf('private fun toastNoPicker(');
  const m = chat.slice(start, end);
  assert.ok(m.length > 0, '权限面板实现必须存在');
  assert.ok(m.includes('commands.execute'), '必须走 commands.execute');
  assert.ok(m.includes('/permission'), '必须发 /permission 命令');
  assert.ok(m.includes('danger-full-access'), '要识别危险档');
  assert.ok(m.includes('auto'), '自动档也要二次确认');
});

test('加号面板用 commands.list 生成动态命令行', () => {
  // 目录拉取抽到 fetchAttachCatalogs，与 openAttachSheet 一起构成加号面板接线。
  const start = chat.indexOf('private fun openAttachSheet(');
  const end = chat.indexOf('private fun mergeAttachGroups(');
  const m = chat.slice(start, end);
  assert.ok(m.includes('commands.list'), '加号面板要拉 commands.list');
  assert.ok(m.includes('runCommand('), '静态快捷行仍直接执行 runCommand');
  assert.ok(m.includes('insertSlash('), '动态命令行点选补全输入框');
});
