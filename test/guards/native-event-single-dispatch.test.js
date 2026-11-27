// B0 基座：事件从 Rust 到 View 只有一条写入路径。
// 现在 NativeShell 的 fallback 与 onEvent 各调一次 dispatchCoreEvent，一份事件处理两遍。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

test('核心事件分发只有一个调用点', () => {
  const shell = readNative('NativeShell.kt');
  const hits = shell.match(/dispatchCoreEvent\(/g) || [];
  assert.equal(
    hits.length,
    2,
    `期望 1 处定义 + 1 处调用，实际 ${hits.length} 处：双分发仍在`,
  );
});

test('事件总线不再持有 fallback 回落分支', () => {
  const bus = readNative('ShellEventBus.kt');
  assert.doesNotMatch(bus, /fallback\s*:/, 'Bus 不再接收 fallback 回调');
  assert.doesNotMatch(bus, /fallback\(event\)/, 'Bus 不再回落核心分发');
});
