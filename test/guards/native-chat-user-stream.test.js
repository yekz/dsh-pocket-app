// 原生聊天页守卫：主输入框发送只进排队坞；排队坞点发送才乐观上屏，服务端帧按 requestId 去重。
// 本仓无 JVM，Kotlin 行为靠模拟器真机验证；这里钉住分派分支与去重结构不被改回空实现。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource, readNative } from '../helpers/native-source.js';

const chatView = nativeSource();
const controller = readFileSync(new URL('../../app/src-tauri/android/native/ChatSessionController.kt', import.meta.url), 'utf8');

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
  assert.match(controller, /"user\/message"\s*->/, '控制器必须把 user/message 识别成 User 动作');
  const body = bodyOf(chatView, 'private fun onFrame(');
  assert.match(body, /FrameEvent\.User\s*->\s*handleUserMessage\(/, 'View 收到 User 动作交给 handleUserMessage');
});

test('handleUserMessage 按 requestId 认领快照，重复帧跳过', () => {
  const body = bodyOf(chatView, 'private fun handleUserMessage(');
  assert.match(body, /"user"/, '按 source.kind === user 判定，避免把系统消息画成用户气泡');
  assert.match(body, /rpcId/, '宿主把 requestId 写成 user/message 的 source.rpcId');
  assert.match(body, /session\.isDrawn\(/, '已画过的 id 不再画第二遍');
  assert.match(body, /session\.pendingFor\(/, '拿到本机快照的图片缩略图');
  assert.match(body, /session\.markDrawn\(/, '画完标记已上屏');
  assert.match(body, /addUser\(/, '外部会话的消息仍要画');
});

test('主输入框发送只排队，不在会话窗口画气泡', () => {
  const body = bodyOf(chatView, 'private fun send(');
  assert.doesNotMatch(body, /addUser\(/, '排队消息不能先出现在会话窗口');
  assert.match(body, /requestId/, '每条消息带唯一 id，供帧精确认领');
  assert.match(body, /session\.addPending\(requestId, text, images\)/, '本地快照按 id 登记');
  assert.match(body, /streamClient\.sendMessage\(sessionId, text, requestId, parts\)/, '仍走原生发送端点');
  assert.match(body, /loadQueue\(\)/, '成功后刷新排队坞');
});

test('主输入框发送失败保留草稿并按 id 撤快照', () => {
  const send = bodyOf(chatView, 'private fun send(');
  const failBranch = send.slice(send.indexOf('if (!ok) {'), send.indexOf('} else {'));
  assert.match(failBranch, /session\.dropPending\(requestId\)/, '失败要撤掉本条快照，保证重试能重新登记');
  assert.doesNotMatch(failBranch, /msgRoot\.removeView\(/, '主输入框没画气泡，无需撤视图');
  assert.doesNotMatch(failBranch, /setText\(""\)/, '失败不能清空文本');
  assert.doesNotMatch(failBranch, /clearAttachments\(/, '失败不能清空附件');
});

test('排队坞点发送走 updateQueue 且乐观上屏', () => {
  const start = chatView.indexOf('queueDock = QueueDockView(');
  assert.notEqual(start, -1, '找不到排队坞回调');
  const chunk = chatView.slice(start, chatView.indexOf('// 输入区', start));
  assert.match(chunk, /kind == "steer"/, '只对排队坞的发送按钮开新逻辑');
  assert.match(chunk, /session\.addPending\(steerRequestId, steerText, images\)/, '登记本地快照');
  assert.match(chunk, /addUser\(/, '点排队坞发送才立即画气泡');
  assert.match(chunk, /session\.markDrawn\(/, '画完标记已上屏，帧回来不重复');
  assert.match(chunk, /NativeQueue\.update\(shell\.relayPort, sessionId, id, kind, text\)/, '仍走 updateQueue');
  assert.match(chunk, /msgRoot\.removeView\(/, '失败要撤掉刚画的气泡');
});

test('renderHistory 只补回已上屏的本地快照', () => {
  const body = bodyOf(chatView, 'private fun renderHistory(');
  assert.match(body, /removeAllViews\(\)/, '历史仍整体重画');
  assert.match(body, /session\.peekPending\(/, '快照只读不取走');
  assert.match(body, /historyUserCounts/, '按文本计数判已落盘');
  assert.match(body, /p\.drawn/, '只补已上屏的快照，仍在排队的不上会话窗口');
  assert.match(body, /addUser\(p\.text, p\.images\)/, '补回气泡带原缩略图');
  assert.match(body, /session\.dropPending\(p\.id\)/, '已落盘的撤掉快照');
  assert.doesNotMatch(body, /session\.drainPending\(/, '重画不能清空已发快照');
});

test('发送端点请求体带 requestId，宿主才能把它写成 source.rpcId', () => {
  const stream = readNative('NativeStreamClient.kt');
  const sigStart = stream.indexOf('fun sendMessage(');
  const sig = stream.slice(sigStart, stream.indexOf('Thread({', sigStart));
  assert.match(sig, /requestId: String/, '传输层要收 id');
  const body = bodyOf(stream, 'fun sendMessage(');
  assert.match(body, /put\("requestId", requestId\)/, 'POST body 必须带 id');
});

test('Controller 区分排队与已上屏快照', () => {
  assert.match(controller, /data class PendingLocal\(/, '本地快照仍是会话状态');
  assert.match(controller, /val id: String/, '快照带 requestId');
  assert.match(controller, /var drawn: Boolean = false/, '快照带已上屏标记');
  assert.match(controller, /fun addPending\(id: String, text: String/, '登记按 id');
  assert.match(controller, /fun pendingFor\(id: String, text: String\)/, '按 id 优先、文本兜底取快照');
  assert.match(controller, /fun isDrawn\(id: String, text: String\): Boolean/, '判重按已上屏标记');
  assert.match(controller, /fun markDrawn\(id: String, text: String\)/, '画完标记');
  assert.match(controller, /fun peekPending\(\): List<PendingLocal>/, '历史重画只读快照');
  assert.match(controller, /fun dropPending\(id: String\)/, '失败与已落盘按 id 撤销');
  assert.doesNotMatch(controller, /fun takePending\(/, '不再按文本消费快照');
});
