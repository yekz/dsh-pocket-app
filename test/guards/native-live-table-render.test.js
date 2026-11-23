// 单一渲染入口守卫：实时正文与历史正文都走 Markdown.renderInto（真表格 TableLayout）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';
const root = new URL('../../', import.meta.url);
const view = nativeSource();

const renderStart = view.indexOf('fun renderAnswer(');
const renderBody = view.slice(renderStart, view.indexOf('\n  }', renderStart) + 4);
test('实时正文走 renderInto，表格出真 TableLayout，不再降级成文本', () => {
  // 正文渲染抽到 ChatTurnRenderer.renderAnswer。
  assert.match(renderBody, /Markdown\.renderInto\(/, '实时正文必须用 renderInto 渲染');
  assert.doesNotMatch(renderBody, /answerView\.text\s*=\s*Markdown\.render\(/, '实时正文不得再用 render 降级表格');
  assert.match(renderBody, /removeAllViews\(\)/, 'renderInto 前要先清空容器，避免流式追加重复');
});
