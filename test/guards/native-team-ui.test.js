// 守卫：App 里的智能体团队入口只有一处口径。
//
// 需求：模型面板有「是否启用智能体团队」的开关，默认开启；启用后输入框模型左侧
// 出现一粒自绘团队图标。这里钉住结构，防止后续改版把开关或图标改丢、或把默认
// 开启钉死成永远不读宿主状态。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const CHAT = 'app/src-tauri/android/native/NativeChatView.kt';
const PANEL = 'app/src-tauri/android/native/NativeInlinePanel.kt';
const GLYPHS = 'app/src-tauri/android/native/Glyphs.kt';

test('模型面板有智能体团队开关行，状态来自宿主', () => {
  const chat = read(CHAT);
  assert.match(chat, /智能体团队/, '模型面板要出现「智能体团队」入口');
  assert.match(chat, /team\.get/, '打开会话要读宿主团队状态');
  assert.match(chat, /team\.set/, '拨开关要写宿主团队状态');
});

test('面板行支持开关渲染：状态位与整行点击同在', () => {
  const panel = read(PANEL);
  assert.match(panel, /val toggle: Boolean\?/, '行配置要有开关状态位');
  assert.match(panel, /buildToggle\(row\.toggle == true\)/, '开关按行状态画');
});

test('团队图标是自绘的，画在模型胶囊左边', () => {
  const glyphs = read(GLYPHS);
  assert.match(glyphs, /class Team\(/, '团队图标要在 Glyphs 里自绘');
  const chat = read(CHAT);
  const iconAt = chat.indexOf('bar.addView(teamIcon');
  const chipAt = chat.indexOf('bar.addView(modelChip');
  assert.ok(iconAt > 0, '输入栏要挂团队图标');
  assert.ok(chipAt > 0, '输入栏要挂模型胶囊');
  assert.ok(iconAt < chipAt, '团队图标必须在模型胶囊左侧');
  assert.match(chat, /teamIcon\.visibility\s*=/, '未启用时要能藏起来');
});
