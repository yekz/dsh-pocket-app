// B1：Rust nav 下发的身份全字段投影进状态存储。
// 现在 onViewState 只取 viewMode，serverId / sessionId / seq 下载即丢。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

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

test('nav 身份按代次全字段投影', () => {
  const body = bodyOf(readNative('NativeShell.kt'), 'private fun onViewState(vs: ViewState)');
  assert.match(body, /vs\.seq/, '用 seq 判代次，旧 nav 不能翻转新画面');
  assert.match(body, /vs\.serverId/, '投影当前机器');
  assert.match(body, /vs\.sessionId/, '投影当前会话');
});

test('nav 身份写入走状态存储的单一入口', () => {
  const body = bodyOf(readNative('NativeShell.kt'), 'private fun onViewState(vs: ViewState)');
  assert.match(body, /dispatch\(/, '身份写入必须经 Store.dispatch');
});
