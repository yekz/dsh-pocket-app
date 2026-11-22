// 单一渲染入口守卫：实时正文与历史正文都走 Markdown.renderInto（真表格 TableLayout）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = new URL('../../', import.meta.url);
const view = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');

const flushStart = view.indexOf('private fun flushLiveTurn()');
const flush = view.slice(flushStart, view.indexOf('\n  }', flushStart) + 4);
test('实时正文走 renderInto，表格出真 TableLayout，不再降级成文本', () => {
  assert.match(flush, /Markdown\.renderInto\(/, 'flushLiveTurn 必须用 renderInto 渲染实时正文');
  assert.doesNotMatch(flush, /answerView\.text\s*=\s*Markdown\.render\(/, '实时正文不得再用 render 降级表格');
  assert.match(flush, /removeAllViews\(\)/, 'renderInto 前要先清空容器，避免流式追加重复');
});
