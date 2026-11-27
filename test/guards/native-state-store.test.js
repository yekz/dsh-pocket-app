// B0 基座：Activity 级唯一状态存储。
// 现在身份与开关分散在 Shell、Activity 与各 View，写错状态在结构上无法被拦住。
import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeFiles, readNative } from '../helpers/native-source.js';

test('存在唯一状态存储文件', () => {
  assert.ok(nativeFiles().includes('NativeStateStore.kt'), '需要 NativeStateStore.kt 作为唯一状态家');
});

test('状态快照含身份与代次', () => {
  const src = readNative('NativeStateStore.kt');
  assert.match(src, /data class NativeState/, '状态是不可变快照');
  assert.match(src, /SessionKey/, '身份按机器加会话建模');
  assert.match(src, /val gen: Long/, '状态带单调代次');
});

test('业务域有显式失败态而非静默旧值', () => {
  const src = readNative('NativeStateStore.kt');
  assert.match(src, /sealed class Domain/, '业务域是显式状态机');
  assert.match(src, /Failed/, '失败是一个可以被渲染的状态');
});

test('状态写入有单一 dispatch 入口', () => {
  const src = readNative('NativeStateStore.kt');
  assert.match(src, /fun dispatch\(/, '所有写入走 dispatch');
});
