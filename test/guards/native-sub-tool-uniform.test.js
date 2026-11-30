// 子工具与普通工具只差一个缩进（先红）：实时侧过去走 subRows + handleSubCall 的独立建行/回填，
// 普通工具走 toolRows + ensureTool + handleToolResult。两套机制导致新卡型（present / 图片）在子行失效。
// 这里钉住：同一个键空间、同一个建行入口、同一个结果渲染入口，唯一差别是 Row.isSubTool。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const model = readNative('ChatTurnModel.kt');
const chat = readNative('NativeChatView.kt');
const state = readNative('ChatRenderState.kt');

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

test('Row 带 isSubTool，Turn 不再另开 subRows 键空间', () => {
  assert.match(model, /var isSubTool: Boolean = false/, '子行标记只控制缩进');
  assert.doesNotMatch(model, /val subRows/, '子行与普通行共用 toolRows');
  assert.doesNotMatch(chat, /turn\.subRows/, '实时侧不再读写 subRows');
});

test('建行入口唯一：缩进由 addRow 统一加，ensureTool 只多一个参数', () => {
  const add = bodyOf(chat, 'private fun addRow(');
  assert.match(chat, /private fun addRow\([\s\S]{0,260}?indent: Boolean = false/, 'addRow 收缩进参数');
  assert.match(add, /if \(indent\) \{[\s\S]{0,100}?rowView\.setPadding/, '缩进只在建行时加一次');
  assert.match(add, /isSubTool = indent/, '标记同步写入 Row');
  const ensure = bodyOf(chat, 'private fun ensureTool(');
  assert.match(chat, /private fun ensureTool\([\s\S]{0,180}?indent: Boolean = false/, 'ensureTool 透传缩进');
  assert.match(ensure, /addRow\([\s\S]{0,240}?indent = indent/, '建行走同一入口');
});

test('子调用起止都走 ensureTool + 统一结果渲染', () => {
  const sub = bodyOf(chat, 'private fun handleSubCall(');
  assert.match(sub, /ensureTool\(turn, subId, indent = true\)/, '子行由统一入口建');
  assert.match(sub, /applyToolResult\(/, '子结果走统一渲染，不再单独写 IO 卡');
  assert.doesNotMatch(sub, /addIoBlock\(target\.detail/, '不再自建输出卡');
  assert.match(sub, /toolNamesById\[subId\]|setToolName\(turn\.state, subId/, '工具名进同一张表');
  assert.match(sub, /toolArgsById\[subId\]|appendToolArgs\(turn\.state, subId/, '参数进同一张表');
});

test('父结果按 toolCallId 精确认领，不再抢子行', () => {
  const live = bodyOf(chat, 'private fun handleToolResult(');
  assert.match(live, /toolCallId/, '读结果里的 callId');
  assert.match(live, /containsKey\(/, '有精确键就用它');
  assert.match(live, /markToolDone/, '精确键也要标记完成');
  assert.match(live, /toolRows\?\.values[\s\S]{0,200}?isSubTool/, '去重只看子行标记');
});

test('历史回放的子行也走 addRow 的缩进参数', () => {
  const hist = bodyOf(chat, 'private fun addToolRow(');
  assert.match(hist, /addRow\([\s\S]{0,300}?indent = indent/, '历史与实时同一套建行');
  assert.doesNotMatch(hist, /rowView\.setPadding\(Theme\.dp\(activity, DETAIL_INSET_DP\)/, '不再单独补缩进');
});

test('父子标题行共用 toolPreview：专属口径优先，description 兜底', () => {
  const text = readNative('ChatToolText.kt');
  const preview = text.slice(text.indexOf('fun toolPreview('));
  assert.match(preview, /arrayOf\("path", "file_path", "filePath", "url", "pattern"\)/,
    '读取类先看路径');
  assert.match(preview, /arrayOf\("path", "file_path", "filePath", "description"\)/,
    '写入类先看路径');
  assert.match(preview, /arrayOf\("description", "code", "command", "cmd"\)/,
    '代码类先看 description');
  const sub = bodyOf(chat, 'private fun handleSubCall(');
  assert.doesNotMatch(sub, /row\.label\.text =/, '左侧标签仍是工具类型，不改成描述');
  const live = bodyOf(chat, 'private fun handleToolResult(');
  assert.match(live, /applyToolResult\(/, '父行同样走统一结果入口');
});

test('历史与实时都把工具参数归一成同一套再渲染', () => {
  const hist = bodyOf(chat, 'private fun addToolRow(');
  const live = bodyOf(chat, 'private fun handleToolResult(');
  const sub = bodyOf(chat, 'private fun handleSubCall(');
  for (const [name, body] of [['历史', hist], ['实时父行', live], ['实时子行', sub]]) {
    assert.match(body, /applyToolResult\(/, name + '走同一个渲染入口');
  }
  assert.match(bodyOf(chat, 'private fun toolImageRefs('), /optString\("attachmentId", ""\)/,
    '图片引用归一按 attachmentId');
});

test('子行先登记工具名再建行，标签不串到上一个工具', () => {
  const sub = bodyOf(chat, 'private fun handleSubCall(');
  const setName = sub.indexOf('renderState.setToolName(turn.state, subId, name)');
  const ensure = sub.indexOf('ensureTool(turn, subId, indent = true)');
  assert.ok(setName >= 0, '子调用名要进同一张表');
  assert.ok(ensure >= 0, '子行由统一入口建');
  assert.ok(setName < ensure, '先登记名字再建行，否则图标与标签取自上一个工具');
});
