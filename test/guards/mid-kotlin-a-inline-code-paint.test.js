// M-28: InlineCodeSpan.draw 改了 paint 的 style/color/strokeWidth 却不还原。
// 同一行后面的文字会继承行内代码的描边与颜色，深浅主题都会串色。
// 同文件里的 CodeCardSpan / ImagePlaceholderSpan 已给出保存与还原的口径。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(
  new URL('../../app/src-tauri/android/native/Markdown.kt', import.meta.url),
  'utf8',
);

test('M-28 行内代码画完要还原 paint 的 style、color、strokeWidth', () => {
  const cls = src.indexOf('private class InlineCodeSpan');
  assert.notEqual(cls, -1, '找不到 InlineCodeSpan');
  const start = src.indexOf('override fun draw(', cls);
  assert.notEqual(start, -1, '找不到 InlineCodeSpan.draw');
  const body = src.slice(start, src.indexOf('\n    }', start));

  assert.match(body, /oldColor\s*=\s*paint\.color/, '进入时保存原颜色');
  assert.match(body, /oldStyle\s*=\s*paint\.style/, '进入时保存原样式');
  assert.match(body, /oldWidth\s*=\s*paint\.strokeWidth/, '进入时保存原描边宽度');
  assert.match(body, /paint\.color\s*=\s*oldColor/, '退出时还原颜色');
  assert.match(body, /paint\.style\s*=\s*oldStyle/, '退出时还原样式');
  assert.match(body, /paint\.strokeWidth\s*=\s*oldWidth/, '退出时还原描边宽度');
});
