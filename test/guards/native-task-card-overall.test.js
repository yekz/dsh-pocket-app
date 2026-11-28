// 任务树卡头整体进度口径：必须取全树更新后的加权读数，不能取本卡任务行的完成数。
// 症状：Web 显示 100.00% > 95.83%，App 按本卡 5 行未完成任务算成 0%。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const card = readNative('ToolCallCard.kt');
const view = readNative('NativeChatView.kt');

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

test('卡数据持有整体进度，解析从结果树取', () => {
  assert.match(card, /val overall: String/, 'ToolCallCardData 要能带全树整体进度');
  const read = bodyOf(card, 'internal fun overallProgressOf(');
  assert.match(read, /optJSONObject\("tree"\)/, '先读结果的 tree');
  assert.match(read, /progress\.optDouble\("progress",/, '读 tree.progress.progress');
  assert.match(read, /measureOverallProgress\(/, '没有进度字段时按任务复算');
  const parse = bodyOf(card, 'private fun parseTimeline(');
  assert.match(parse, /overallProgressOf\(output\)/, '解析时把整体进度写进卡数据');
});

test('整体进度显示两位小数，未满封顶 99.99%', () => {
  const format = bodyOf(card, 'internal fun formatOverallProgress(');
  assert.match(format, /coerceIn\(0\.0, 1\.0\)/, '先把进度夹到 0..1');
  assert.match(format, /99\.99/, '未满的树不能显示 100.00%');
  assert.match(format, /%.2f%%/, '卡头与 Web 同为两位小数');
});

test('缺进度字段时按 weight 加权重算根进度', () => {
  const measure = bodyOf(card, 'internal fun measureOverallProgress(');
  assert.match(measure, /"parent"/, '要按 parent 建子树');
  assert.match(measure, /"weight"/, '要按 weight 归一化');
  assert.match(measure, /"done"/, '叶子按 done=[x,y] 算');
  assert.match(measure, /0\.9999/, '未全完成的组封顶 0.9999');
});

test('变化态与卡头都先用整体读数，按行完成数只作兜底', () => {
  const fallback = /data\.overall\.ifEmpty \{ progressPercent\(data\.tasks\) \}/;
  assert.match(bodyOf(view, 'private fun attachProgressDelta('), fallback, '缓存的前后读数必须同口径');
  assert.match(bodyOf(view, 'private fun renderTimelineCard('), fallback, '卡头先画全树读数');
  assert.match(card, /fun progressPercent\(tasks: List<ToolCallRow>\): String/, '保留按行兜底');
  assert.match(card, /tasks\.count \{ it\.isDone \}/, '兜底仍复用行级完成判据');
});
