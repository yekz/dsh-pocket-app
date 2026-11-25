// S6 先红守卫：原生切会话直接报目标，不再 eval 本地页桥。
// 页面桥只服务冷启动与页面主动上报；原生路径 eval 一次会多付 JNI 往返与第二次 show()。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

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

test('原生分支直接调 noteCurrentTarget，不再 eval window.__pocketOpenChatView', () => {
  const body = bodyOf(shell, 'override fun openSessionInMode(');
  assert.match(body, /noteCurrentTarget\(serverId,\s*sessionId\)/, '原生模式必须直接回报目标');
  assert.doesNotMatch(body, /evalScript\(["']window\.__pocketOpenChatView/, '原生模式不能再 eval 页面桥');
});

test('noteCurrentTarget 仍是页面 JNI 桥的入口，冷启动上报不丢', () => {
  // tools/patch-android-gradle.mjs 的 @JavascriptInterface noteTarget 调这个 2 参签名。
  assert.match(nativeSource(), /fun noteCurrentTarget\(serverId: String, sessionId: String\)/);
  assert.match(bodyOf(shell, 'fun noteCurrentTarget('), /chatView\?\.show\(\)/, '页面主动上报仍要在原生模式接力 show');
});
