// 原生聊天页「底栏统计跟随当前会话」守卫。
// 真机现象：壳换了目标会话后，统计轮询按新会话取数、又被 renderedSessionId 判据丢掉，
// 底栏永久停在旧会话读数上（5 轮 138 步 / 201 tok/s），而宿主已是 6 轮 139 步 / 201.2。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const chatView = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');

function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数：' + signature);
  const open = source.indexOf('{', start + signature.length);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error('函数没有闭合：' + signature);
}

test('统计轮询每拍先对齐壳的目标会话', () => {
  const body = bodyOf(chatView, 'private fun startStatsPoll()');
  assert.ok(body.includes('syncFromShell()'), '轮询要先对齐会话，否则换会话后读数永久冻结');
  assert.match(body, /if \(syncFromShell\(\)\) return/, '已切换时本次 tick 不再补排，避免重复定时器');
});

test('syncFromShell 换会话时走重置与重连', () => {
  const body = bodyOf(chatView, 'private fun syncFromShell(');
  assert.ok(body.includes('resetForSession()'), '换会话必须先清旧画面');
  assert.ok(body.includes('connect()'), '换会话后要重连流与历史');
  assert.ok(body.includes('shell.currentSessionId'), '目标取壳的当前会话');
});

test('断线重连成功后重启统计轮询', () => {
  const body = bodyOf(chatView, 'private fun onState(');
  assert.ok(body.includes('startStatsPoll()'), '重连成功要恢复轮询，否则统计停在重连前');
});
