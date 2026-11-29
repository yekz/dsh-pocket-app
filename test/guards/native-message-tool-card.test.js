import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * 消息投递工具调用卡守卫。
 * 判据来自网页端样式：折叠行「发送消息 · 代理名」，卡内「调用结果」标签，
 * 一行是代理名 + 送达状态，正文是消息全文。send_message 不得再走子代理清单卡。
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const native = join(root, 'app', 'src-tauri', 'android', 'native');

function read(name) {
  return readFileSync(join(native, name), 'utf8');
}

function bodyOf(text, signature) {
  const start = text.indexOf(signature);
  assert.ok(start >= 0, `找不到 ${signature}`);
  const end = text.indexOf('\n  }', start);
  assert.ok(end > start, `${signature} 没有结束`);
  return text.slice(start, end);
}

test('send_message 从子代理清单移出，走独立消息卡类别', () => {
  const card = read('ToolCallCard.kt');
  assert.match(card, /private val MESSAGE_TOOLS = setOf\("send_message"\)/, '消息投递工具有独立清单');
  assert.match(card, /fun isMessageTool\(name: String\): Boolean/, '要有消息工具判定入口');
  assert.match(card, /internal enum class ToolCardKind \{[^}]*\bMESSAGE\b/, '卡片类别要含消息投递');
  const subagent = card.match(/private val SUBAGENT_TOOLS = setOf\(([^)]*)\)/)?.[1] ?? '';
  assert.doesNotMatch(subagent, /send_message/, 'send_message 不能再进子代理清单');
});

test('消息卡读代理名与消息正文，按结果给出送达状态', () => {
  const card = read('ToolCallCard.kt');
  const body = bodyOf(card, 'private fun parseMessage(');
  assert.match(body, /str\(argObj, "agent"\)/, '代理名从参数 agent 读');
  assert.match(body, /str\(argObj, "message"\)/, '消息正文从参数 message 读');
  assert.match(body, /"消息已送达"/, '送达状态有中文文案');
  assert.match(body, /ToolCardKind\.MESSAGE/, '解析结果标记为消息卡');
});

test('折叠行只显示代理名，不摊整包 JSON', () => {
  const text = read('ChatToolText.kt');
  const body = bodyOf(text, 'fun toolPreview(');
  assert.match(body, /contains\("send_message"\)/, '预览要认消息投递工具');
  assert.match(body, /optString\("agent"/, '预览取参数里的代理名');
});

test('原生聊天把 send_message 接到消息卡，画出结果标签与正文', () => {
  const view = read('NativeChatView.kt');
  assert.match(view, /ToolCallCard\.isMessageTool\(name\)/, '统一入口要认消息工具');
  assert.match(
    view,
    /parse\(args, output, label, subagentTool, goalTool, deliverTool, createTree, jobTool, messageTool, ptyTool\)/,
    '按类别把消息工具交给对应解析',
  );
  assert.match(view, /ToolCardKind\.MESSAGE -> renderMessageCard\(data, label\)/, '消息类别分派到专用绘制');
  const card = bodyOf(view, 'private fun renderMessageCard(');
  assert.match(card, /"调用结果"/, '卡内要有调用结果标签');
  assert.match(card, /statusText/, '结果行显示送达状态');
  assert.match(card, /\.note/, '正文显示消息全文');
});
