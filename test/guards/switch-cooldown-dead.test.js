// 回切参数 SSOT：判定已统一走 switch.rs 的 decide。
// lib.rs 里留下的旧常量没有任何读取方，属于死代码，注释也不该继续引用它们。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const lib = readFileSync(new URL('app/src-tauri/src/lib.rs', root), 'utf8');

test('lib.rs 不再声明 SWITCH_STREAK 死常量', () => {
  assert.doesNotMatch(lib, /^\s*const SWITCH_STREAK\b/m, 'SWITCH_STREAK 已由 switch.rs 接管，不能再声明');
});

test('lib.rs 不再声明 SWITCH_COOLDOWN_SECS 死常量', () => {
  assert.doesNotMatch(lib, /^\s*const SWITCH_COOLDOWN_SECS\b/m, 'SWITCH_COOLDOWN_SECS 已由 switch.rs 接管，不能再声明');
});

test('回切防抖注释指向 switch::decide 且写当前参数', () => {
  const s = lib.lastIndexOf('/// 4. **回切防抖**');
  assert.ok(s >= 0, '要有回切防抖这条说明');
  const block = lib.slice(s, lib.indexOf('fn spawn_watcher', s));
  assert.match(block, /switch::decide/, '注释要指向真正的判定入口 switch::decide');
  assert.doesNotMatch(block, /SWITCH_STREAK|SWITCH_COOLDOWN_SECS/, '注释不得再引用已删除的死常量');
  assert.match(block, /20 秒/, '注释要写当前的候选稳定时长 20 秒');
  assert.match(block, /60 秒/, '注释要写当前的冷却时长 60 秒');
});
