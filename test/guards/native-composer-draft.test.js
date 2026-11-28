// 原生输入草稿守卫：发送成功之前不许清空输入框。
// 失败、网络异常、会话切换导致回包作废时，用户编辑的文本与附件必须留在原处。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const view = readNative('NativeChatView.kt');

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

test('发送前不清空输入框：清空必须发生在 sendMessage 的成功回调里', () => {
  const callAt = send.indexOf('streamClient.sendMessage(');
  const clearAt = send.indexOf('input.setText("")');
  assert.notEqual(callAt, -1, 'send() 必须调用 sendMessage');
  assert.notEqual(clearAt, -1, 'send() 必须在成功后清空输入框');
  assert.ok(
    clearAt > callAt,
    '输入框清空必须在 sendMessage 之后（成功回调内），当前在发送前就清了',
  );
});

test('发送前不清空附件：附件快照后只在成功回调里清界面', () => {
  const callAt = send.indexOf('streamClient.sendMessage(');
  const clearAt = send.indexOf('clearAttachments()');
  assert.notEqual(callAt, -1, 'send() 必须调用 sendMessage');
  assert.notEqual(clearAt, -1, 'send() 必须在成功后清空附件');
  assert.ok(
    clearAt > callAt,
    '附件清空必须在 sendMessage 之后（成功回调内），当前在发送前就清了',
  );
});

test('失败回包保留草稿：失败分支不许清空文本或收起输入栏', () => {
  const failBranch = send.slice(send.indexOf('if (!ok) {'), send.indexOf('} else {'));
  assert.match(failBranch, /setBusy\(false\)/, '失败要退出 busy 态');
  assert.match(failBranch, /session\.dropPending\(requestId\)/, '失败要按 id 撤掉本条快照，保证重试能重新登记');
  assert.doesNotMatch(failBranch, /setText\(""\)/, '失败不能清空文本');
  assert.doesNotMatch(failBranch, /clearAttachments\(/, '失败不能清空附件');
  assert.doesNotMatch(failBranch, /collapseComposer\(/, '失败不能收起输入栏');
});

test('会话作废回包保留草稿：切会话后不清空当前输入框', () => {
  const guard = send.slice(send.indexOf('if (!session.belongsTo(sessionId))'), send.indexOf('if (!ok) {'));
  assert.match(guard, /return@sendMessage/, '会话作废要直接返回');
  assert.doesNotMatch(guard, /setText\(""\)/, '会话作废不能清空文本');
  assert.doesNotMatch(guard, /clearAttachments\(/, '会话作废不能清空附件');
});

test('去重快照有失败撤销入口：Controller 提供 dropPending 且按 id 删一条', () => {
  const controller = readNative('ChatSessionController.kt');
  const drop = controller.slice(controller.indexOf('fun dropPending('));
  assert.match(drop, /pendingLocal\.remove\(pending\)/, '按 id 删除匹配的那一条快照');
});

test('失败要留下可见原因：失败分支把错误写进输入区下方的提示条，不只弹 Toast', () => {
  const failBranch = send.slice(send.indexOf('if (!ok) {'), send.indexOf('} else {'));
  assert.match(failBranch, /showSendError\(/, '失败要把原因写进持久提示条');
  assert.match(failBranch, /showSendError\([^)]*\berror\b/, '提示条要带上失败原因');
});

test('成功发送清掉旧失败提示：成功分支调 clearSendError', () => {
  const successBranch = send.slice(send.indexOf('} else {'));
  assert.match(successBranch, /clearSendError\(\)/, '成功要清掉上一次的失败提示');
});

test('失败提示条常驻：收起输入栏不许藏掉它，点一下才能收', () => {
  const collapse = bodyOf(view, 'private fun collapseComposer(');
  assert.doesNotMatch(collapse, /sendErrorLine\.visibility\s*=\s*View\.GONE/, '收起输入栏不能把失败原因一起藏掉');
  const clear = bodyOf(view, 'private fun clearSendError(');
  assert.match(clear, /sendErrorLine\.visibility = View\.GONE/, '只有主动清理才收起提示条');
  const banner = view.slice(view.indexOf('sendErrorLine = Theme.text('), view.indexOf('composer.addView(sendErrorLine'));
  assert.match(banner, /setOnClickListener \{ clearSendError\(\) \}/, '点提示条即收起');
});

test('失败提示条在总结条下方、输入框上方：composer 里 index 2，文字写明发送失败', () => {
  assert.match(view, /composer\.addView\(sendErrorLine, 2,/, '提示条排在排队坞与总结条之后');
  assert.match(view, /composer\.addView\(summaryStrip, 1,/, '总结条在提示条上方');
  assert.match(view, /"发送失败："/, '文案写明是发送失败');
  assert.match(view, /sendErrorLine = Theme\.text\(activity, [\d.]+f, palette\.blocked\)/, '用受阻红，与普通状态行区分');
});

test('切换会话清掉上一会话的失败提示', () => {
  const reset = bodyOf(view, 'private fun resetForSession(');
  assert.match(reset, /clearSendError\(\)/, '换会话不能带着上一会话的失败原因');
});

test('成功回包只清本次发出的文本，不抹在途新草稿', () => {
  const successBranch = send.slice(send.indexOf('} else {'));
  assert.match(
    successBranch,
    /val draftChanged = input\.text\.toString\(\)\.trim\(\)\s*!=\s*text/,
    '回包时先比对当前文本与本次发出的文本，不一致就保留新草稿',
  );
});
