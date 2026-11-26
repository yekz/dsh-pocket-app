// 守卫模型面板顶部：不画标题、文字左沿对齐供应商行、开关轨道看得见。
// 只钉排版与可见性规则，不重复 native-chat-model-badge.test.js 的功能断言。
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

test('模型面板不画标题', () => {
  const p = bodyOf(view, 'private fun showModelPanel(');
  assert.match(p, /PanelConfig\(\s*""/, '标题参数留空，省一整行高度');
  assert.doesNotMatch(p, /"选择模型"/, '面板顶部不再写标题');
});

test('团队行、搜索框、快捷词文字左沿都落在供应商行的 14dp', () => {
  const card = bodyOf(panel, 'private fun buildCard(');
  const pinned = card.slice(card.indexOf('config.pinnedRow?.let'), card.indexOf('config.searchHint'));
  assert.match(
    pinned,
    /setMargins\(Theme\.dp\(activity, 0f\), 0, Theme\.dp\(activity, 0f\), Theme\.dp\(activity, 10f\)\)/,
    '团队行 0dp margin + 14dp 内边距 = 14dp，与供应商行文字同轨',
  );
  const search = bodyOf(panel, 'private fun buildSearch(');
  assert.match(
    search,
    /setMargins\(Theme\.dp\(activity, 2f\), 0, Theme\.dp\(activity, 2f\), Theme\.dp\(activity, 2f\)\)/,
    '搜索框 2dp margin + 12dp 内边距 = 14dp',
  );
  const quick = bodyOf(panel, 'private fun buildQuickSearches(');
  assert.match(
    quick,
    /setMargins\(Theme\.dp\(activity, 4f\), Theme\.dp\(activity, 2f\), Theme\.dp\(activity, 4f\), Theme\.dp\(activity, 6f\)\)/,
    '快捷词左右 4dp 保持 14dp 文字轨，底部留 6dp 与供应商行分开',
  );
});

test('团队开关副标题不重复状态、不写长说明', () => {
  const row = bodyOf(view, 'private fun teamRow(');
  assert.doesNotMatch(row, /已开启：/, '开关已表达状态，副标题不重复状态词');
  assert.doesNotMatch(row, /同一张任务板/, '副标题去掉长说明');
  assert.match(row, /队友可领任务/, '副标题保留队友可领任务的信息');
});

test('开关轨道在浅色纸面上看得见', () => {
  const toggle = bodyOf(panel, 'private fun buildToggle(');
  assert.doesNotMatch(toggle, /palette\.clayWash/, 'clayWash 只有 14% alpha，浅色纸面上几乎看不见');
  assert.match(toggle, /palette\.lineStrong/, '关闭态用深一档灰，不用极淡的 line');
  assert.match(panel, /private fun clayTrack\(\)[\s\S]{0,120}?0x66 shl 24/, '开启态用 40% alpha 陶土色');
});

test('搜索框不画放大镜，保留淡底和 38dp 高度', () => {
  const search = bodyOf(panel, 'private fun buildSearch(');
  assert.doesNotMatch(search, /setCompoundDrawablesWithIntrinsicBounds/, '不再画左侧图标');
  assert.doesNotMatch(panel, /private fun searchIcon\(\)/, '放大镜自绘代码已删除');
  assert.match(
    search,
    /setPadding\(Theme\.dp\(activity, 12f\), 0, Theme\.dp\(activity, 12f\), 0\)/,
    '12dp 内边距恢复文字左沿 14dp',
  );
  assert.match(search, /Theme\.rounded\(searchFill\(\)/, '底色仍用更淡的一档');
  assert.match(search, /Theme\.dp\(activity, 38f\)/, '高度仍是 38dp');
  assert.match(panel, /private fun searchFill\(\)/, '淡底色有单一出处');
});
