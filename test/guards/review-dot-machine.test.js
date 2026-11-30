// 回归：抽屉画会话状态点时必须按会话所属机器查账本。
// 2026-11-30 复发：账本内部已按 serverId 查（review-key-machine.test.js），
// 但 DrawerView 两处调用与 ShellActions 签名都没传机器，非当前机器的历史会话全变蓝点。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const native = (name) => readFileSync(new URL(`../../app/src-tauri/android/native/${name}`, import.meta.url), 'utf8');
const actions = () => native('ShellActions.kt');
const shell = () => native('NativeShell.kt');
const drawer = () => native('DrawerView.kt');

test('ShellActions.stateOf 接收会话所属机器', () => {
  assert.match(actions(), /fun stateOf\(session: SessionRow, serverId: String\): SessionState/, '接口必须让调用方传所属机器');
});

test('NativeShell.stateOf 把所属机器转给账本', () => {
  assert.match(shell(), /override fun stateOf\(session: SessionRow, serverId: String\): SessionState = ledger\.stateOf\(session, serverId\)/, '壳必须转发 serverId');
});

test('DrawerView.stateIcon 接收会话所属机器', () => {
  assert.match(drawer(), /private fun stateIcon\(session: SessionRow, serverId: String, p: Theme\.Palette\): View/, '状态图标必须拿到所属机器');
});

test('抽屉按所属机器调用状态判定', () => {
  const src = drawer();
  assert.match(src, /shell\.stateOf\(session, serverId\)/, '状态判定必须传 serverId');
  assert.doesNotMatch(src, /shell\.stateOf\(session\)/, '不能再退回默认当前机器');
});

test('状态图标两处调用都传所属机器', () => {
  const src = drawer();
  assert.equal((src.match(/stateIcon\(session, serverId, p\)/g) || []).length, 2, '进行中区与会话列表各一处');
  assert.doesNotMatch(src, /stateIcon\(session, p\)/, '不能再漏传 serverId');
});
