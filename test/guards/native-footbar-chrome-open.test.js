// 底栏已移除：壳保留 syncFootChrome 空实现，旧调用点无需逐个删改。
import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';
const shell = readNative('NativeShell.kt');
const all = nativeSource();

test('底栏已移除，syncFootChrome 退化成空实现', () => {
  assert.match(shell, /private fun syncFootChrome\(\) = Unit/, '统一入口保留为空实现，兼容旧调用点');
  assert.doesNotMatch(shell, /private var footBar/, '壳不再持有底栏');
  assert.doesNotMatch(all, /syncFootChrome\(\)[\s\S]{0,80}?setNativeChrome\(/, '不再收放底栏两端按键');
});

test('聊天页 show/close 调用点仍保留同步入口', () => {
  // NativeChatView 的 open 由 show/close 维护；壳在每个调用点之后调一次空实现。
  const calls = [...shell.matchAll(/chatView\?\.(show|close)\(\)/g)];
  assert.ok(calls.length >= 4, '壳里有多个 show/close 调用点');
  for (const m of calls) {
    const after = shell.slice(m.index, m.index + 160);
    assert.match(after, /syncFootChrome\(\)/, m[0] + ' 之后要同步底栏');
  }
});
