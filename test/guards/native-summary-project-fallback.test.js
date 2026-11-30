// 综合栏左侧的项目名是空态兜底，不能和活动树标题并排拼在一起。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const chat = readFileSync(new URL('../../app/src-tauri/android/native/NativeChatView.kt', import.meta.url), 'utf8');
const bodyOf = (source, signature) => {
  const at = source.indexOf(signature);
  if (at < 0) return '';
  const end = source.indexOf('\n  }\n', at);
  return end < 0 ? source.slice(at) : source.slice(at, end + 4);
};

test('项目名只在耗时与活动树标题都为空时显示', () => {
  const body = bodyOf(chat, 'private fun updateSummaryElapsed(');
  assert.match(body, /summaryTimelineTitle\.isEmpty\(\)/, '取项目名前必须判活动树标题为空');
  assert.match(body, /elapsed\.ifEmpty|elapsed\.isEmpty\(\)/, '取项目名前必须判耗时为空');
  const fallback = body.indexOf('stripProjectName');
  const titleCheck = body.indexOf('summaryTimelineTitle.isEmpty()');
  assert.ok(fallback > titleCheck, '项目名回退必须排在标题判空之后');
});
