// 子代理 / 目标工具卡：默认折叠、文字同左沿、上下留白。
// 用户反馈 2026-11-28：等待消息卡无法指出在等哪个子代理，不该默认展开；
// 卡内文字比标题右偏且行挤在一起；两张通知卡也要留出上下间距。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const view = readNative('NativeChatView.kt');

function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `找不到函数：${signature}`);
  const open = source.indexOf('{', start + signature.length);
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

const constants = view.slice(
  view.indexOf('companion object'), view.indexOf('private val palette'),
);
const apply = () => bodyOf(view, 'private fun applyToolResult(');
const subagent = () => bodyOf(view, 'private fun renderSubagentCard(');
const agentRow = () => bodyOf(view, 'private fun toolAgentRow(');
const notice = () => bodyOf(view, 'private fun addNoticeCard(');
const callCard = () => bodyOf(view, 'private fun renderToolCallCard(');

test('子代理卡与目标卡结果到达后不默认展开', () => {
  const body = apply();
  assert.match(body, /cardData\.kind == ToolCardKind\.SUBAGENT \|\| cardData\.kind == ToolCardKind\.GOAL/,
    '只有子代理与目标两类走折叠分支');
  const fold = body.slice(body.indexOf('cardData.kind == ToolCardKind.SUBAGENT'));
  assert.match(fold, /row\.lazyDetail = build/, '折叠时把构建挂到行上，点开才建卡');
  assert.doesNotMatch(fold.slice(0, fold.indexOf('} else')), /row\.userOpen = true/,
    '折叠分支不能标成已展开');
  assert.doesNotMatch(fold.slice(0, fold.indexOf('} else')), /row\.detail\.visibility = View\.VISIBLE/,
    '折叠分支不能把明细设为可见');
});

test('任务树等其它卡仍默认展开', () => {
  const body = apply();
  assert.match(body, /row\.userOpen = true/, '其它卡仍标成已展开');
  assert.match(body, /row\.detail\.visibility = View\.VISIBLE/, '其它卡明细仍直接可见');
});

test('子代理卡有卡壳上下留白与卡头到明细的间距', () => {
  assert.match(constants, /TOOL_CARD_GAP_V_DP\s*=\s*6f/, '卡片上下留白常量');
  assert.match(constants, /TOOL_CARD_HEAD_GAP_DP\s*=\s*6f/, '卡头到明细的间距常量');
  assert.match(callCard(), /topMargin\s*=\s*Theme\.dp\(activity,\s*TOOL_CARD_GAP_V_DP\)/,
    '卡片上方留白');
  assert.match(callCard(), /bottomMargin\s*=\s*Theme\.dp\(activity,\s*TOOL_CARD_GAP_V_DP\)/,
    '卡片下方留白');
  assert.match(subagent(), /TOOL_CARD_HEAD_GAP_DP/, '卡头与子代理行之间留间距');
});

test('子代理行文字与卡头同左沿，状态点移到行尾', () => {
  assert.match(subagent(), /toolAgentRow\(task\)/, '子代理卡用自己的行绘制');
  assert.doesNotMatch(subagent(), /toolStatusRow\(task\)/, '不再用带前置圆点的通用状态行');
  const row = agentRow();
  const textAt = row.indexOf('text = task.title');
  const dotAt = row.indexOf('background = Theme.rounded(dotColor');
  assert.ok(textAt >= 0 && dotAt > textAt, '标题文字在前，状态点在行尾');
  assert.match(row, /setPadding\(0, Theme\.dp\(activity, TOOL_CARD_ROW_PAD_V_DP\)/,
    '状态行上下留白具名');
  assert.match(constants, /TOOL_CARD_ROW_PAD_V_DP\s*=\s*8f/, '行上下留白 8dp');
});

test('通知卡之间留出上下间距，段内间距口径不变', () => {
  assert.match(constants, /NOTICE_CARD_GAP_V_DP\s*=\s*6f/, '通知卡上下留白常量');
  assert.match(notice(), /NOTICE_CARD_GAP_V_DP/, '通知卡行引用留白常量');
  assert.match(constants, /NOTICE_HEADER_PAD_V_DP\s*=\s*5f/, '标题灰条竖向 5dp 不变');
  assert.match(constants, /NOTICE_LINE_GAP_DP\s*=\s*4f/, '副标题与正文 4dp 不变');
});
