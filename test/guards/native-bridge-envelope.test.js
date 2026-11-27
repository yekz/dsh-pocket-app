// B0 基座：桥回包统一带代次与身份信封。
// 现在 Rust 各 Method 直接返回裸 JSON，Kotlin 逐个手写归属判据，漏一处就跨会话污染。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readNative } from '../helpers/native-source.js';

const rustBridge = () =>
  readFileSync(new URL('../../app/src-tauri/src/native_bridge.rs', import.meta.url), 'utf8');

function bodyAfter(source, signature, maxChars = 900) {
  const at = source.indexOf(signature);
  assert.notEqual(at, -1, `找不到函数：${signature}`);
  return source.slice(at, at + maxChars);
}

test('Rust 桥出口统一包代次信封', () => {
  const body = bodyAfter(rustBridge(), 'pub fn dispatch(');
  assert.match(body, /wrap_envelope|"gen"/, 'dispatch 必须给每个回包加 gen 信封');
});

test('Kotlin 桥入口提供代次与身份门控', () => {
  const src = readNative('NativeShellBridge.kt');
  assert.match(src, /BridgeReply/, '桥回包有强类型信封');
  assert.match(src, /appliedGen|gen\s*<=|gen\s*</, '桥入口按代次丢弃旧回包');
});
