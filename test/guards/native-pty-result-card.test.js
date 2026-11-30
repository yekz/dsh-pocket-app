import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * 终端类工具结果卡守卫。
 * 判据来自网页端：卡头「工具名 · 会话 id」，卡内先「调用结果」，
 * 结果行是 id + 状态，元信息一行（wait / 第 A-B 行，共 N 行），正文用等宽块。
 * 真实样本：job_output 尾部 `[status: completed, wait: inferred_idle]`，
 * terminal_read 尾部 `[lines: 450-475 of 503]`，失败结果正文以 `Error:` 开头。
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const native = join(root, 'app', 'src-tauri', 'android', 'native');

function read(name) {
  return readFileSync(join(native, name), 'utf8').replaceAll('\r\n', '\n');
}

function bodyOf(text, signature) {
  const start = text.indexOf(signature);
  assert.ok(start >= 0, `找不到 ${signature}`);
  const end = text.indexOf('\n  }', start);
  assert.ok(end > start, `${signature} 没有结束`);
  return text.slice(start, end);
}

test('终端类工具单独成类，六个工具都要认', () => {
  const card = read('ToolCallCard.kt');
  const list = card.match(/private val PTY_TOOLS = setOf\(([\s\S]*?)\)\n/)?.[1] ?? '';
  for (const name of [
    'job_output', 'job_kill', 'terminal_read', 'terminal_open', 'terminal_send', 'terminal_close',
  ]) {
    assert.match(list, new RegExp(`"${name}"`), `${name} 属于终端类`);
  }
  assert.match(card, /fun isPtyTool\(name: String\): Boolean/, '要有终端工具判定入口');
  assert.match(card, /internal enum class ToolCardKind \{[\s\S]*?\bPTY\b/, '卡片类别要含终端结果卡');
});

test('解析剥掉尾部元信息，翻成中文行号与状态', () => {
  const body = bodyOf(read('ToolCallCard.kt'), 'private fun parsePty(');
  assert.ok(body.includes("lastIndexOf('[')"), '尾标记按方括号识别');
  assert.match(body, /"lines"/, '读 lines 行窗口');
  assert.match(body, /lineWindow\(/, '行窗口交给 lineWindow 翻中文');
  const window = bodyOf(read('ToolCallCard.kt'), 'private fun lineWindow(');
  assert.match(window, /行，共/, '行窗口翻成「第 A-B 行，共 N 行」');
  assert.match(body, /"status"/, '读 status 状态');
  assert.match(body, /wait: /, 'wait 原样保留给元信息行');
  assert.match(body, /"Error:"/, '正文以 Error: 开头判为失败');
  assert.match(body, /"job_id"/, '目标 id 先读参数里的 job_id');
  assert.match(body, /"sessionId"/, '目标 id 也读参数里的 sessionId');
});

test('终端结果卡按网页端层级画：调用结果、结果行、元信息、等宽正文', () => {
  const render = bodyOf(read('NativeChatView.kt'), 'private fun renderPtyCard(');
  assert.match(render, /调用结果/, '卡内先给调用结果标签');
  assert.match(render, /toolCardBox\(/, '与其它工具卡共用卡壳，但不重复写卡头');
  assert.match(render, /palette\.done/, '完成态用完成色点');
  assert.match(render, /Theme\.Face\.MONO/, '正文用等宽字体');
  const block = bodyOf(read('NativeChatView.kt'), 'private fun ptyBodyBlock(');
  assert.match(block, /maxHeight/, '正文限高，长输出不顶满屏幕');
});

test('统一入口把终端工具接到结果卡，折叠行改成「工具名 · id」', () => {
  const view = read('NativeChatView.kt');
  const result = bodyOf(view, 'private fun applyToolResult(');
  assert.match(result, /ToolCallCard\.isPtyTool\(name\)/, '统一入口要认终端工具');
  assert.match(result, /setTextColor\(if \(cardData\.failed\) palette\.blocked else palette\.muted\)/,
    '失败行的折叠预览要转成失败色');
  const dispatch = bodyOf(view, 'private fun renderToolCallCard(');
  assert.match(dispatch, /ToolCardKind\.PTY -> renderPtyCard\(data, label\)/, '按类别分派到终端结果卡');
});

test('折叠行预览给会话 id，不再摊参数 JSON', () => {
  const body = bodyOf(read('ChatToolText.kt'), 'fun toolPreview(');
  assert.match(body, /isPtyTool|terminal_|job_output/, '预览要认终端类工具');
  assert.match(body, /"· /, '预览给「· id」而不是整包 JSON');
});
