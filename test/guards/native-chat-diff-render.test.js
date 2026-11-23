// 原生聊天 diff 渲染守卫：专业渲染必须落在独立模块里，且两条路都走它。
// 历史工具卡与实时工具卡若各自拼 Spannable，样式会再次漂移。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');
const chatView = nativeSource();
const theme = read('app/src-tauri/android/native/Theme.kt');
const history = read('lib/native/history.mjs');

test('Kotlin 有独立 DiffRender：行底色、hunk 头、词级高亮、长度上限', () => {
  const src = read('app/src-tauri/android/native/DiffRender.kt');
  assert.match(src, /object DiffRender/);
  assert.ok(src.includes('BackgroundColorSpan'), '增删行要有整行底色，不能只换字色');
  assert.ok(src.includes('@@'), '必须解析并渲染 hunk 头');
  assert.ok(src.includes('commonPrefix'), '必须做行内公共前缀裁剪，才有词级高亮');
  assert.ok(src.includes('commonSuffix'), '必须做行内公共后缀裁剪，才有词级高亮');
  assert.ok(src.includes('MAX_DIFF_CHARS'), '大 diff 要限长，防止主线程卡死');
  assert.ok(src.includes('TypefaceSpan("monospace")'), 'diff 必须等宽，否则对不齐');
});

test('历史与实时工具卡都调用 DiffRender.render，不再各自上色', () => {
  assert.ok(chatView.includes('DiffRender.render('), 'NativeChatView 必须调用统一渲染器');
  // renderDiff 已抽到 ChatToolText，切片终点改为同文件里的下一个函数。
  const renderDiff = chatView.slice(
    chatView.indexOf('fun renderDiff('),
    chatView.indexOf('fun setDiff('),
  );
  assert.ok(renderDiff.includes('DiffRender.render('));
  assert.ok(!renderDiff.includes('line.startsWith("+")'), 'renderDiff 不得再自己逐行刷色');
});

test('Theme 调色板新增 diff 底色与强调用色，浅深两套都定义', () => {
  for (const field of ['diffAddBg', 'diffDelBg', 'diffAddStrong', 'diffDelStrong']) {
    assert.match(theme, new RegExp('val ' + field + ': Int'), 'Palette 缺字段 ' + field);
    assert.equal(
      (theme.match(new RegExp(field + ' = ', 'g')) ?? []).length,
      2,
      field + ' 必须在 light / dark 两套里各赋值一次',
    );
  }
});

test('历史 diff 生成走统一算法模块，不再用逐行位置比对', () => {
  assert.ok(history.includes("from './diff.mjs'"), 'history.mjs 必须复用 diff.mjs');
  assert.ok(history.includes('unifiedDiff('), 'diffFromTexts 必须委托给 unifiedDiff');
});
