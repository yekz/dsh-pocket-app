import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const CHAT = 'app/src-tauri/android/native/NativeChatView.kt';
const SPEC = 'design/app-design/DESIGN_SPEC.md';

// 原生 UI 不好单测，这里钉住源码里的终态行结构与文案；像素级效果走模拟器实测。

test('聊天页有独立的终态行，挂在输入栏上方', () => {
  const src = read(CHAT);
  assert.match(src, /private lateinit var endStatusLine: TextView/, '终态行是 TextView');
  const rowIndex = src.indexOf('root.addView(endStatusLine');
  const composerIndex = src.indexOf('root.addView(composer');
  assert.ok(rowIndex > 0, '终态行挂在 root 上');
  assert.ok(composerIndex > 0 && rowIndex < composerIndex, '终态行在输入栏上方');
});

test('终态行覆盖已完成 / 已停止 / 失败三种状态', () => {
  const src = read(CHAT);
  assert.match(src, /private enum class EndKind/, '终态用明确枚举');
  for (const kind of ['DONE', 'STOPPED', 'FAILED']) {
    assert.match(src, new RegExp(`\\b${kind}\\b`), `枚举覆盖 ${kind}`);
  }
  for (const label of ['已完成', '已停止', '失败：']) {
    assert.ok(src.includes(`"${label}"`), `文案包含 ${label}`);
  }
});

test('停止生成与正常结束分别落 STOPPED 与 DONE', () => {
  const src = read(CHAT);
  const abortBody = src.slice(src.indexOf('private fun abort()'), src.indexOf('private fun setBusy('));
  assert.match(abortBody, /showEndStatus\(EndKind\.STOPPED\)/, '手工停止落 STOPPED');
  const finishBody = src.slice(src.indexOf('private fun finishTurn()'), src.indexOf('// ---- 会话图片条'));
  assert.match(finishBody, /showEndStatus\(EndKind\.DONE\)/, 'turn/end 落 DONE');
});

test('失败摘要读宿主会话投影，不另造状态源', () => {
  const src = read(CHAT);
  assert.match(src, /shell\.sessionRow\(/, '失败从会话投影取');
  assert.match(src, /sessionRow\([^)]*\)\?\.error/, '读投影的 error 字段');
  assert.match(src, /END_ERROR_MAX/, '长错误摘要有显示上限');
});

test('终态优先级：失败盖过停止，停止盖过完成', () => {
  const src = read(CHAT);
  const fn = src.slice(src.indexOf('private fun showEndStatus('), src.indexOf('private fun clearEndStatus('));
  assert.match(fn, /if \(rank <= endRank\) return/, '低优先级不能覆盖高优先级');
  assert.ok(fn.indexOf('FAILED -> 3') < fn.indexOf('STOPPED -> 2'), '失败排在停止之上');
  assert.ok(fn.indexOf('STOPPED -> 2') < fn.indexOf('DONE -> 1'), '停止排在完成之上');
});

test('换会话与新一轮都清掉上一轮的终态', () => {
  const src = read(CHAT);
  const resetBody = src.slice(src.indexOf('private fun resetForSession()'), src.indexOf('private fun loadStats()'));
  assert.match(resetBody, /clearEndStatus\(\)/, '换会话清终态');
  const newTurnBody = src.slice(src.indexOf('private fun newTurn('), src.indexOf('private fun currentTurn()'));
  assert.match(newTurnBody, /clearEndStatus\(\)/, '新一轮清终态');
});

test('设计规范补上「已停止」终态文案', () => {
  const spec = read(SPEC);
  assert.match(spec, /已停止/, '规范不再把「停止无文案」列为差异');
  assert.match(spec, /终态行/, '规范写清终态行位置');
});
