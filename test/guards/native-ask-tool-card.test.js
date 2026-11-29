// 提问工具卡守卫（用户 2026-11-29 截图反馈）：
// ask_user_question 在聊天里把 questions/answers 两段 JSON 直接摊开。
// 本仓无 JVM，Kotlin 行为靠真机验证；这里钉住两态接线与文案不被改回去。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const card = readNative('ToolCallCard.kt');
const view = readNative('NativeChatView.kt');
const text = readNative('ChatToolText.kt');

function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `找不到 ${signature}`);
  const end = source.indexOf('\n  }', start);
  assert.ok(end > start, `${signature} 没有结束`);
  return source.slice(start, end);
}

test('提问工具单独成卡类别，工具名判定不混进其它卡', () => {
  assert.match(card, /internal enum class ToolCardKind \{[^}]*\bASK\b/, '卡片类别要含提问');
  assert.match(card, /ASK_TOOLS = setOf\("ask_user_question"\)/, '提问工具有独立清单');
  assert.match(card, /fun isAskTool\(name: String\): Boolean/, '要有提问工具判定入口');
  assert.match(card, /lowercase\(Locale\.ROOT\)/, '工具名大小写归一后再比');
});

test('提问卡读 questions 与 answers，按有无结果给待答/已答两态', () => {
  const body = bodyOf(card, 'fun parseAsk(');
  assert.match(body, /optJSONArray\("questions"\)/, '题目从参数 questions 读');
  assert.match(body, /optJSONArray\("answers"\)/, '选择从结果 answers 读');
  assert.match(body, /"待回答"/, '没有结果时写待回答');
  assert.match(body, /"已回答"/, '结果到达时写已回答');
  assert.match(body, /ToolCardKind\.ASK/, '解析结果标记为提问卡');
  assert.match(body, /str\(q, "question"\)/, '题目正文取 question 字段');
  assert.match(body, /selected/, '已选题取 selected 字段');
});

test('结果入口把提问工具交给专用解析，不再画原始 JSON', () => {
  assert.match(view, /ToolCallCard\.isAskTool\(name\)/, '统一入口要认提问工具');
  assert.match(view, /ToolCallCard\.parseAsk\(args, output, label\)/, '提问走自己的解析');
  assert.match(view, /ToolCardKind\.ASK -> renderAskCard\(data, label\)/, '类别分派到专用绘制');
  const apply = bodyOf(view, 'private fun applyToolResult(');
  assert.match(apply, /askTool/, '结果渲染要认出提问工具');
  assert.match(apply, /!askTool/, '折叠行不被卡片摘要顶掉，保留题目正文');
});

test('提问卡画出每道题与已选答案，两态用不同状态色', () => {
  const body = bodyOf(view, 'private fun renderAskCard(');
  assert.match(body, /toolCardShell\(/, '与其它工具卡共用卡壳');
  assert.match(body, /data\.tasks/, '逐题渲染');
  assert.match(body, /task\.note/, '卡内画已选答案');
  assert.match(body, /palette\.clay/, '待答用进行中色');
  assert.match(body, /palette\.done/, '已答用完成色');
  assert.match(body, /toolEmptyRow\(/, '拿不到题目时给空态，不摊 JSON');
});

test('实时流式与历史在途都先画待答卡', () => {
  const flush = bodyOf(view, 'private fun flushLiveTurn()');
  assert.match(flush, /refreshAskCards\(turn\)/, '流式刷新每拍都更新提问卡');
  const refresh = bodyOf(view, 'private fun refreshAskCards(');
  assert.match(refresh, /ToolCallCard\.isAskTool\(name\)/, '只处理提问工具行');
  assert.match(refresh, /ToolCallCard\.parseAsk\(args, "", name\)/, '结果未到按待回答画');
  assert.match(refresh, /row\.detail\.visibility = View\.VISIBLE/, '待答卡直接展开');
  const add = bodyOf(view, 'private fun addToolRow(');
  const pending = add.slice(add.indexOf('tailPending &&'), add.indexOf('applyToolResult('));
  assert.match(pending, /ToolCallCard\.parseAsk\(args, "", label\)/, '历史在途也先画待答卡');
});

test('selected 是数组时只取元素，标量兜底且去重', () => {
  const body = bodyOf(card, 'fun parseAsk(');
  assert.match(body, /val choices = answer\.optJSONArray\("selected"\)/, '先按数组读取');
  assert.match(body, /if \(choices == null\)/, '数组不在才走标量兜底');
  assert.doesNotMatch(body, /val single = str\(answer, "selected"\)\s*\n\s*if \(single\.isNotEmpty\(\)\) values\.add\(single\)/,
    '不能把数组字面量也当成一项');
  assert.match(body, /values\.distinct\(\)\.joinToString\("、"\)/, '已选值去重后拼接');
});

test('状态只在题目行画一次，卡头摘要留空', () => {
  const body = bodyOf(card, 'fun parseAsk(');
  assert.match(body, /ToolCallCardData\(fallbackTitle, "", rows, true, ToolCardKind\.ASK\)/, '卡头不重复状态文案');
  assert.match(body, /statusText = statusText/, '题目行保留状态文案');
  const cardBody = bodyOf(view, 'private fun renderAskCard(');
  assert.match(cardBody, /task\.statusText/, '状态文案只在题目行画');
});

test('折叠行按第一题正文预览，不摊整包 JSON', () => {
  const preview = bodyOf(text, 'fun toolPreview(');
  assert.match(preview, /"ask_user_question"/, '预览要认提问工具');
  assert.match(preview, /optJSONArray\("questions"\)/, '预览取第一题');
  assert.match(preview, /optString\("question"/, '预览取题目正文');
});
