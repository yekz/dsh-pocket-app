// 行高一致性守卫：正文用固定像素行高，不依赖字体自然行高（CJK 比 Latin 高导致中英行距不齐）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = new URL('../../', import.meta.url);
const md = readFileSync(new URL('app/src-tauri/android/native/Markdown.kt', root), 'utf8');

test('正文行高用固定像素 LineHeightSpan，不再用倍数 setLineSpacing', () => {
  assert.match(md, /class FixedLineHeight/, '要有固定行高 span');
  const flush = md.slice(md.indexOf('fun flushOut()'), md.indexOf('fun paraGap()'));
  assert.match(flush, /FixedLineHeight/, 'flushOut 要套固定行高 span');
  assert.doesNotMatch(flush, /setLineSpacing\(0f, lh\)/, '不得再用倍数行距（中英文行高不一致的根源）');
});
