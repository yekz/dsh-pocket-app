// 守卫：App 里的智能体团队入口只有一处口径。
//
// 需求：模型面板有「是否启用智能体团队」的开关，默认开启；输入框模型左侧常驻一粒
// 自绘团队图标，颜色只看本会话有没有共享任务（有＝主题色，没＝默认色）。这里钉住
// 结构，防止后续改版把开关或图标改丢、把颜色退回开关状态或串到别的会话。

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
  assert.match(chat, /teamIcon\.visibility = View\.VISIBLE/, '团队图标常驻，不靠隐藏表达没用团队');
});

test('团队图标按本会话共享任务数着色，颜色不读开关状态', () => {
  const chat = read(CHAT);
  const actions = read('app/src-tauri/android/native/ShellActions.kt');
  const shell = read('app/src-tauri/android/native/NativeShell.kt');

  // 判据是 /live 快照里的共享任务数，不在只有轮步/token 的 /native/stats 里。
  assert.match(actions, /fun teamTaskTotal\(sessionId: String\): Int/, '壳要暴露本会话共享任务数');
  assert.match(shell, /override fun teamTaskTotal\(sessionId: String\): Int/, '壳要实现共享任务数读数');
  assert.match(shell, /sessionId == liveSnapshotSessionId/, '快照要认会话，上一会话的任务不能给这条上色');
  assert.match(chat, /shell\.teamTaskTotal\(sessionId\) > 0/, '聊天页按共享任务数判断');
  assert.match(
    chat,
    /teamIcon\.setColor\(if \(used\) palette\.clayText else palette\.ink2\)/,
    '有共享任务上主题色，没有回默认色',
  );
  assert.doesNotMatch(
    chat,
    /teamIcon\.visibility = if \(teamAvailable && teamEnabled\)/,
    '图标不再跟着团队开关显隐',
  );

  // 快照每 3 秒才换一次，颜色必须在统计回包和换会话时重算，不能停在上一会话。
  const statsAt = chat.indexOf('stats = result');
  assert.ok(statsAt > 0 && chat.indexOf('applyTeamChip()', statsAt) > statsAt, '统计回包后要重算图标颜色');
  const clearAt = chat.indexOf('stats = null');
  assert.ok(clearAt > 0 && chat.indexOf('applyTeamChip()', clearAt) > clearAt, '换会话清统计后要回到默认色');
});
