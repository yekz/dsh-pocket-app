// 用户反馈 2026-11-29：等待消息行在等待中不显示呼吸点和读秒，还带一句「0 在跑 · 1位」。
// 根因是历史回放把「只有 tool/call、没有 tool/result」的在途调用当成结果渲染：
// 立刻 finishRow，预览被参数造出的假摘要顶掉，结果到达时又新建第二行。
// 本仓无 JVM，Kotlin 行为靠真机验证；这里钉住这五条结构不被改回去。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const chat = readNative('NativeChatView.kt');
const text = readNative('ChatToolText.kt');

const bodyOf = (source, signature) => {
  const start = source.indexOf(signature);
  if (start < 0) return '';
  const end = source.indexOf('\n  }', start);
  return end < 0 ? source.slice(start) : source.slice(start, end);
};

test('历史在途工具行不进结果渲染，先点亮呼吸点再返回', () => {
  const addToolRow = bodyOf(chat, 'private fun addToolRow(');
  assert.match(addToolRow, /tailPending: Boolean/, '历史在途行要有独立入参');
  assert.match(addToolRow, /endMs == 0L/, '判据取「没有结果终点」');
  const pendingBranch = addToolRow.indexOf('tailPending &&');
  const resultRender = addToolRow.indexOf('applyToolResult(');
  assert.ok(pendingBranch >= 0, '要有在途分支');
  assert.ok(resultRender > pendingBranch, '在途分支必须在结果渲染之前');
  const between = addToolRow.slice(pendingBranch, resultRender);
  assert.match(between, /return/, '在途分支要提前返回，不能落到 finishRow');
  assert.match(between, /markRowRunning\(turn, row\)/, '在途行要点亮呼吸点');
  assert.match(between, /pendingToolRows\[callId\]/, '在途行要按 callId 登记，等结果回填');
  assert.match(between, /row\.startedAt =/, '读秒起点取调用事件时刻');
});

test('tool/result 先按 callId 认领历史在途行，不再新建第二张卡', () => {
  const result = bodyOf(chat, 'private fun handleToolResult(');
  assert.match(result, /pendingToolRows\.remove\(/, '结果到达先查在途表');
  assert.match(result, /pending\.row/, '认领到就复用那一行');
  assert.match(result, /pending\??\.name/, '工具名取在途行登记的，不靠实时轮');
});

test('读秒覆盖历史在途行，等待期间没有新帧也继续走', () => {
  const tick = bodyOf(chat, 'private val liveTick: Runnable');
  assert.match(tick, /for \(pending in pendingToolRows\.values\)/, '计时循环要带上在途行');
  assert.match(tick, /historyDuration\(pending\.row\.startedAt, now\)/, '在途行按当前时刻算已用时间');
  assert.match(tick, /pendingToolRows\.isNotEmpty\(\)/, '只有实时轮时也要为在途行续排');
});

test('散场要收掉在途行：轮末、关页、换会话、重画历史', () => {
  const stop = bodyOf(chat, 'private fun stopPendingToolRows()');
  assert.match(stop, /pendingToolRows\.clear\(\)/, '收尾要清表');
  assert.match(stop, /setRunning\(false\)/, '呼吸点要停');
  assert.match(bodyOf(chat, 'private fun finishTurn()'), /stopPendingToolRows\(\)/, '轮末收尾');
  assert.match(bodyOf(chat, 'fun close()'), /stopPendingToolRows\(\)/, '关页收尾');
  assert.match(bodyOf(chat, 'private fun resetForSession()'), /stopPendingToolRows\(\)/, '换会话收尾');
  assert.match(bodyOf(chat, 'private fun renderHistory('), /pendingToolRows\.clear\(\)/, '重画历史先清旧表');
});

test('没有结果就不拿参数造卡片摘要，等待消息预览说人话', () => {
  const apply = bodyOf(chat, 'private fun applyToolResult(');
  assert.match(apply, /output\.isNotEmpty\(\) \|\| diff\.isNotEmpty\(\) \|\| error\.isNotEmpty\(\)/,
    '预览只在真有结果时被卡片摘要覆盖');
  const preview = bodyOf(text, 'fun toolPreview(');
  assert.match(preview, /"wait_agent"/, '等待消息单独给预览');
  assert.match(preview, /timeout_ms/, '预览读超时参数，不摊原始 JSON');
});
