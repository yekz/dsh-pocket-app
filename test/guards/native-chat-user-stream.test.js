// 原生聊天页「乐观上屏 + requestId 精确去重」守卫：发送即画气泡，服务端帧命中本机 id 跳过。
// 本仓无 JVM，Kotlin 行为靠 MuMu 真机验证；这里钉住分派分支与去重结构不被改回空实现。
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
  // type 路由抽到 ChatSessionController.parseFrame，View 只按 FrameEvent 调 handler。双边断言。
  assert.match(controller, /"user\/message"\s*->/, '控制器必须把 user/message 识别成 User 动作');
  const body = bodyOf(chatView, 'private fun onFrame(');
  assert.match(body, /FrameEvent\.User\s*->\s*handleUserMessage\(/, 'View 收到 User 动作交给 handleUserMessage');
});

test('handleUserMessage 按 source.rpcId 精确认领本地已发消息', () => {
  const body = bodyOf(chatView, 'private fun handleUserMessage(');
  assert.match(body, /"user"/, '按 source.kind === user 判定，避免把系统消息画成用户气泡');
  assert.match(body, /source/, '从 data.source 取来源');
  assert.match(body, /rpcId/, '宿主把 prompt 的 requestId 写成 user/message 的 source.rpcId');
  assert.match(body, /localSentIds/, '本机 id 命中直接跳过，历史重画后的回放也不能重复画');
  assert.match(body, /session\.isLocal\(/, '旧插件不回显 id 时按文本兜底去重');
  assert.match(body, /addUser\(/, '外部会话的消息仍要画');
});

test('send 立刻画气泡并登记 requestId', () => {
  const body = bodyOf(chatView, 'private fun send(');
  assert.match(body, /addUser\(/, '发送消息当场进消息流，不等服务端帧');
  assert.match(body, /requestId/, '每条消息带唯一 id，供帧精确认领');
  assert.match(body, /session\.addPending\(requestId, text, images\)/, '本地快照按 id 登记，供历史重画补回');
  assert.match(body, /localBubbleViews\[requestId\]/, '气泡视图按 id 记下，失败时才能撤掉');
  assert.doesNotMatch(body, /session\.drainPending\(/, 'send 只登记，不取走快照');
});

test('失败撤掉乐观气泡但保留草稿', () => {
  const send = bodyOf(chatView, 'private fun send(');
  const failBranch = send.slice(send.indexOf('if (!ok) {'), send.indexOf('} else {'));
  assert.match(failBranch, /localBubbleViews\.remove\(requestId\)/, '失败要撤掉本条气泡视图');
  assert.match(failBranch, /msgRoot\.removeView\(/, '还要把视图从消息区移除');
  assert.match(failBranch, /session\.dropPending\(requestId\)/, '失败要撤掉本条快照，保证重试能重新登记');
});

test('renderHistory 重画后用快照补回未落盘气泡', () => {
  const body = bodyOf(chatView, 'private fun renderHistory(');
  assert.match(body, /removeAllViews\(\)/, '历史仍整体重画');
  assert.match(body, /session\.peekPending\(/, '快照只读不取走，帧去重还要用它');
  assert.match(body, /historyUserCounts/, '按文本计数判已落盘，重复文本不会被一次吃掉两条');
  assert.match(body, /localBubbleViews\[p\.id\] = addUser\(/, '补回的气泡仍按 id 记住');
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

test('Controller 用 id 认领，文本只作旧版兜底', () => {
  assert.match(controller, /data class PendingLocal\(/, '本地快照仍是会话状态');
  assert.match(controller, /val id: String/, '快照带 requestId');
  assert.match(controller, /fun addPending\(id: String, text: String/, '登记按 id');
  assert.match(controller, /fun isLocal\(id: String, text: String\): Boolean/, 'id 命中优先，文本兜底');
  assert.match(controller, /fun peekPending\(\): List<PendingLocal>/, '历史重画只读快照');
  assert.match(controller, /fun dropPending\(id: String\)/, '失败与已落盘按 id 撤销');
  assert.doesNotMatch(controller, /fun takePending\(/, '不再按文本消费快照');
});
