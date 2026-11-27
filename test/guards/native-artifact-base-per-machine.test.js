// B2：产物 URL 的回环基址按机器存，切机器后不沿用旧机器的端口。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

test('产物回环基址按机器存成映射', () => {
  const src = readNative('RightDrawerView.kt');
  assert.match(
    src,
    /artifactBaseUrl[s]?\s*[:=]\s*.*Map|MutableMap<String, String>/,
    '不再只存一个标量 baseUrl',
  );
});

test('产物行在画的时候按当前机器取基址', () => {
  const src = readNative('RightDrawerView.kt');
  assert.match(
    src,
    /artifactBaseUrls\s*\[.*currentServerId|artifactBaseUrls\[shell\.currentServerId\]/,
    '画 URL 时按当前机器取，不用事件到达时的旧快照',
  );
});

test('Rust 产物事件给所有机器算基址，不只当前机器', () => {
  const src = readNative('NativeShell.kt');
  assert.match(src, /artifactBaseUrls|baseUrls/, '壳侧按机器收集基址');
});
