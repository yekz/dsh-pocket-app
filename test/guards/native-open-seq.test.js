// S1 先红守卫：非驻留 openSession 的回包必须与常驻路径共用序号门。
// A→B 连切时，A 的 JNI 回包若晚到，仍写 currentServerId/currentSessionId 就会把身份倒回去。
// 守卫只认行为：回调入口与 UI 线程体两处都要按 openSeq 丢弃旧回包。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const shell = readNative('NativeShell.kt');

function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `找不到函数：${signature}`);
  const open = source.indexOf('{', start + signature.length - 1);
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

test('非驻留 openSession 取号，迟到回包在 whenComplete 入口被丢弃', () => {
  const body = bodyOf(shell, 'fun openSession(serverId: String, sessionId: String) {');
  assert.match(body, /val seq\s*=\s*\+\+openSeq/, '非驻留路径必须取新序号，和常驻路径共用 openSeq');
  assert.match(
    body,
    /whenComplete\s*\{[\s\S]{0,220}?if \(seq != openSeq\) return@whenComplete/,
    '回调入口必须校验序号，旧回包的错误分支也不能动当前身份',
  );
});

test('回包进入 UI 线程后再次校验序号，才写当前机器与会话', () => {
  const body = bodyOf(shell, 'fun openSession(serverId: String, sessionId: String) {');
  assert.match(
    body,
    /runOnUiThread\s*\{[\s\S]{0,220}?if \(seq != openSeq\) return@runOnUiThread/,
    'UI 线程体必须再校验一次：入队到执行之间仍可能有新一次切换',
  );
  const ui = body.slice(body.indexOf('runOnUiThread {', body.indexOf('SwitchTiming.mark("nav-ack")')));
  const writes = ui.indexOf('currentServerId = serverId');
  const guard = ui.indexOf('if (seq != openSeq) return@runOnUiThread');
  assert.ok(guard > -1 && guard < writes, '序号校验必须出现在身份写入之前');
});
