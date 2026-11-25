// 守卫模型面板顶部四块的视觉对齐与团队开关短文案。
// 只钉排版规则，不重复 native-chat-model-badge.test.js 的功能断言。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');
const panel = read('app/src-tauri/android/native/NativeInlinePanel.kt');
const view = read('app/src-tauri/android/native/NativeChatView.kt');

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

test('模型面板标题与团队开关行左右统一 10dp', () => {
  const card = bodyOf(panel, 'private fun buildCard(');
  const title = card.slice(card.indexOf('config.title.isNotEmpty()'), card.indexOf('config.header'));
  assert.match(
    title,
    /setMargins\(Theme\.dp\(activity, 10f\), 0, Theme\.dp\(activity, 10f\), 0\)/,
    '标题左右边距要与搜索框、快捷词同为 10dp',
  );
  const pinned = card.slice(card.indexOf('config.pinnedRow?.let'), card.indexOf('config.searchHint'));
  assert.match(
    pinned,
    /setMargins\(Theme\.dp\(activity, 10f\), 0, Theme\.dp\(activity, 10f\), Theme\.dp\(activity, 10f\)\)/,
    '团队开关行左右 10dp，下方留 10dp 与搜索区分隔',
  );
});

test('团队开关副标题不重复状态、不写长说明', () => {
  const row = bodyOf(view, 'private fun teamRow(');
  assert.doesNotMatch(row, /已开启：/, '开关已表达状态，副标题不重复状态词');
  assert.doesNotMatch(row, /同一张任务板/, '副标题去掉长说明');
  assert.match(row, /队友可领任务/, '副标题保留队友可领任务的信息');
});
