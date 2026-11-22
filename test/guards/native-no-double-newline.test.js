// 会话渲染：禁止裸 \n\n 制造 UI 间距，段间距必须走规范的 4dp ParagraphGap。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = new URL('../../', import.meta.url);
const md = readFileSync(new URL('app/src-tauri/android/native/Markdown.kt', root), 'utf8');
const view = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');

test('Markdown 段落间距只用 4dp ParagraphGap，不用裸 \n\n', () => {
  assert.match(md, /val gapPx = dp\(context, 4f\)/, '段落间距必须是规范 4dp');
  assert.equal((md.match(/setSpan\(ParagraphGap/g) || []).length, 2, 'render 与 renderInto 都用 ParagraphGap');
  assert.doesNotMatch(md, /append\("\n\n"\)/, 'Markdown 不得用裸 \n\n 造间距');
});

test('会话视图不把裸 \n\n 直接塞进 TextView 当间距', () => {
  assert.doesNotMatch(view, /joinToString\("\n\n"\)/, '不得用 joinToString(\n\n) 造间距');
  assert.doesNotMatch(view, /\.text\s*=\s*sb\.toString\(\)/, '不得把裸 StringBuilder 塞进 TextView');
  const ctx = view.slice(view.indexOf('private fun addContextInjection('), view.indexOf('\n  }', view.indexOf('private fun addContextInjection(')));
  assert.match(ctx, /Markdown\.renderInto\(/, '上下文注入走统一渲染管线');
});
