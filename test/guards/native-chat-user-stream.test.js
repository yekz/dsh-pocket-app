// 原生聊天页「用户消息实时上屏」守卫：user/message 帧分派 + 历史重画不吞本地气泡。
// 本仓无 JVM，Kotlin 行为靠 MuMu 真机验证；这里钉住分派分支与去重结构不被改回空实现。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const chatView = nativeSource();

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

test('onFrame 分派 user/message 到专用处理函数', () => {
  // type 路由抽到 ChatSessionController.parseFrame，View 只按 FrameEvent 调 handler。双边断言。
  const ctrl = readFileSync(new URL('../../app/src-tauri/android/native/ChatSessionController.kt', import.meta.url), 'utf8');
  assert.match(ctrl, /"user\/message"\s*->/, '控制器必须把 user/message 识别成 User 动作');
  const body = bodyOf(chatView, 'private fun onFrame(');
  assert.match(body, /FrameEvent\.User\s*->\s*handleUserMessage\(/, 'View 收到 User 动作交给 handleUserMessage');
});

test('handleUserMessage 只认用户来源并用文本去重', () => {
  const body = bodyOf(chatView, 'private fun handleUserMessage(');
  assert.match(body, /"user"/, '按 source.kind === user 判定，避免把系统消息画成用户气泡');
  assert.match(body, /source/, '从 data.source 取来源');
  assert.match(body, /addUser\(/, '确认后调用 addUser 上屏');
  assert.match(body, /pendingLocal\.firstOrNull|pendingLocal\.remove/, '用本地已发文本集合去重，帧到达才画气泡');
});

test('renderHistory 重画前保留本地未落盘气泡', () => {
  const body = bodyOf(chatView, 'private fun renderHistory(');
  assert.match(body, /removeAllViews\(\)/, '历史仍整体重画');
  assert.match(body, /pendingLocal|localTexts|userTexts|recentLocal/, '重画前先快照本地未落盘文本');
  assert.match(body, /addUser\(/, '重画后补回本地未落盘气泡');
});

test('send 记录本地文本供历史重画去重', () => {
  const body = bodyOf(chatView, 'private fun send(');
  assert.doesNotMatch(body, /addUser\(/, '排队消息不在 send 里画气泡，等帧确认');
  assert.match(body, /pendingLocal\.add/, '发送登记本地文本供去重与帧到达上屏');
  assert.match(body, /pendingLocal|localTexts|userTexts|recentLocal/, '发送时登记本地文本供历史重画恢复');
});
