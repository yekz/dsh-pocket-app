// B3：销毁与重挂时状态收口，监听器不泄漏、会话身份不丢。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readNative } from '../helpers/native-source.js';

const template = () =>
  readFileSync(new URL('../../tools/patch-android-gradle.mjs', import.meta.url), 'utf8');

function bodyOf(source, signature) {
  const at = source.indexOf(signature);
  assert.notEqual(at, -1, `找不到函数：${signature}`);
  const open = source.indexOf('{', at + signature.length);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error(`函数没有闭合：${signature}`);
}

test('Activity 销毁时同时收壳与清状态', () => {
  const body = bodyOf(template(), 'override fun onDestroy()');
  assert.match(body, /shell\?\.unmount\(\)/, 'onDestroy 要 unmount');
  assert.match(body, /stateStore\?\.clear\(\)/, 'onDestroy 要清 Store');
});

test('主题重挂不重建状态存储', () => {
  const body = bodyOf(template(), 'fun applyTheme()');
  assert.doesNotMatch(body, /stateStore\s*=\s*null/, '重挂只换壳，不清 Store');
});

test('unmount 注销网络回调与两个 ticker', () => {
  const body = bodyOf(readNative('NativeShell.kt'), 'fun unmount()');
  assert.match(body, /unregisterNetworkCallback|networkCallback/, '要注销 networkCallback');
  assert.match(body, /stopTicker/, '要摘抽屉计时器');
});

test('抽屉 stopTicker 同时摘掉骨架 ticker', () => {
  const body = bodyOf(readNative('DrawerView.kt'), 'fun stopTicker()');
  assert.match(body, /noteTicker/, '不能只摘 ticker，noteTicker 也会自我续命');
});
