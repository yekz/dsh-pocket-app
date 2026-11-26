// 原生发送在途态守卫：弱网 POST 未回包时，发送键必须不可重复点击并给出可见反馈。
// busy 是「生成态」，sendingRequestId 是「POST 在途态」，两者不能混成一个。
// 本仓无 JVM，Kotlin 行为靠真机验证；这里钉住结构，防止在途门被拆掉。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';
import { readFileSync } from 'node:fs';

const view = readNative('NativeChatView.kt');
const root = new URL('../../', import.meta.url);

/** 截出整个函数体：按花括号配对，抗住内部嵌套块。 */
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

const send = bodyOf(view, 'private fun send(');
const update = bodyOf(view, 'private fun updateSendButton(');
const renderMeta = bodyOf(view, 'private fun renderMeta(');
const reset = bodyOf(view, 'private fun resetForSession(');
const close = bodyOf(view, 'fun close()');

test('在途 id 是单一事实：空串表示没有发送在飞', () => {
  assert.match(view, /private var sendingRequestId = ""/, '要有独立的在途 id，不能用 busy 顶替');
});

test('点击先挡在途，再置在途，且置在 sendMessage 之前', () => {
  assert.match(send, /if \(sendingRequestId\.isNotEmpty\(\)\) return/, '重复点击必须直接返回');
  const gateAt = send.indexOf('if (sendingRequestId.isNotEmpty()) return');
  const setAt = send.indexOf('sendingRequestId = requestId');
  const callAt = send.indexOf('streamClient.sendMessage(');
  assert.ok(gateAt >= 0 && setAt > gateAt && callAt > setAt, '顺序应为挡重入 → 置在途 → 发请求');
  assert.match(
    view,
    /setOnClickListener \{\n\s*\/\/ [^\n]*\n\s*if \(sendingRequestId\.isNotEmpty\(\)\) return@setOnClickListener/,
    '按钮点击回调也要挡在途，不能只靠函数入口',
  );
});

test('任意回包都先清在途，再判会话归属', () => {
  const clearAt = send.indexOf('sendingRequestId = ""');
  const sessionAt = send.indexOf('if (!session.belongsTo(sessionId))');
  assert.ok(clearAt >= 0, '回包必须清在途');
  assert.ok(sessionAt > clearAt, '会话作废回包也要清在途，不能把新会话按钮锁死');
  assert.match(send, /if \(sendingRequestId == requestId\)/, '只清自己那条，不能误清新会话的在途');
});

test('在途态显示中性旋转环并禁用按钮', () => {
  assert.match(view, /sendingIcon = Glyphs\.Spinner\(activity, palette\.ink2, 15f\)/, '在途环用中性色，与陶土停止环分开');
  assert.match(update, /val sending = sendingRequestId\.isNotEmpty\(\)/, '按钮刷新要读在途态');
  assert.match(update, /sendIcon\.visibility = if \(!sending && showSend\)/, '在途时藏起箭头');
  assert.match(update, /stopIcon\.visibility = if \(!sending && !showSend\)/, '在途时藏起停止环');
  assert.match(update, /sendingIcon\.visibility = if \(sending\) View\.VISIBLE else View\.GONE/, '在途时显示旋转环');
  assert.match(update, /sendBtn\.isEnabled = !sending/, '在途时按钮不可点');
  assert.match(update, /sendBtn\.contentDescription = if \(sending\) "正在发送"/, '读屏器也要播报在途态');
});

test('统计行显示正在发送，状态变化即刷新', () => {
  assert.match(renderMeta, /if \(sendingRequestId\.isNotEmpty\(\)\) parts\.add\("正在发送"\)/, '文案落在已有统计行');
  assert.match(send, /sendingRequestId = requestId[\s\S]{0,160}?renderMeta\(\)/, '点击后立即刷新，不等下一拍');
  assert.match(send, /sendingRequestId = ""[\s\S]{0,160}?renderMeta\(\)/, '回包后立即撤销文案');
});

test('换会话与关页清在途', () => {
  assert.match(reset, /sendingRequestId = ""/, '换会话不能带着上一会话的在途态');
  assert.match(close, /sendingRequestId = ""/, '关页不能把在途态留给下次打开');
});

test('设计源有在途态样式', () => {
  const css = readFileSync(new URL('design/app-v3/pages/app.css', root), 'utf8');
  assert.match(css, /\.send-btn\.sending/, '设计源要有在途态');
  assert.match(css, /border-color:\s*var\(--fg2\)/, '在途环用中性色');
});
