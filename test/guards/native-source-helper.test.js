import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeFiles, nativeSource, readNative } from '../helpers/native-source.js';

test('守卫 helper 枚举两个上帝文件与全部原生 Kotlin 源', () => {
  const files = nativeFiles();
  assert.ok(files.includes('NativeShell.kt'), 'helper 要列出 NativeShell.kt');
  assert.ok(files.includes('NativeChatView.kt'), 'helper 要列出 NativeChatView.kt');
  assert.ok(files.length >= 40, `原生 Kotlin 源至少 40 个，实际 ${files.length}`);
});

test('守卫 helper 的全量源码含两个类的声明', () => {
  const source = nativeSource();
  assert.match(source, /class NativeShell\(/, '全量源码要含 NativeShell 类声明');
  assert.match(source, /class NativeChatView\(/, '全量源码要含 NativeChatView 类声明');
});

test('守卫 helper 读单文件与直读一致', () => {
  assert.match(readNative('NativeShell.kt'), /class NativeShell\(/);
  assert.match(readNative('NativeChatView.kt'), /class NativeChatView\(/);
});
