// B2：失败必须落成显式状态，不允许静默沿用上一会话的读数。
// 现在 refreshLive 的失败分支只清在途门就 return，底栏与浮窗继续显示旧数字。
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

test('live 失败分支写入显式失败态', () => {
  const body = bodyOf(readNative('NativeShell.kt'), 'fun refreshLive()');
  assert.match(body, /DomainFailed/, '失败必须 dispatch Failed，不能只 return');
});

test('live 成功分支写入 Ready 态', () => {
  const body = bodyOf(readNative('NativeShell.kt'), 'fun refreshLive()');
  assert.match(body, /DomainReady/, '成功要 dispatch Ready');
});

test('浮窗只对当前会话的读数开放', () => {
  const src = readNative('NativeShell.kt');
  assert.match(
    src,
    /liveSnapshotSessionId\s*==\s*currentSessionId|liveSnapshotSessionId\s*!=\s*currentSessionId/,
    '浮窗打开前要核对快照归属，旧会话快照不得渲染',
  );
});
