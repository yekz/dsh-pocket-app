// 时间线浮窗卡头：活动树标题（note）放左，标题+计数放右，两者互换。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const view = () => readNative('LivePanelView.kt');

test('card 支持 note 在前', () => {
  const src = view();
  assert.match(src, /noteFirst: Boolean = false/, 'card 有 noteFirst 参数');
  assert.match(src, /if \(noteFirst\)/, '按参数排布卡头');
});

test('时间线卡头标题在前，副标题在后', () => {
  const src = view();
  const call = src.slice(src.indexOf('card("时间线"'), src.indexOf('card("时间线"') + 120);
  assert.doesNotMatch(call, /noteFirst = true/, '不启用 note 在前');
});

test('note 在前时先加 noteView 再加标题', () => {
  const src = view();
  // 从 if (noteFirst) 到它自己的 } else { 之间，先 addView(noteView) 再 addView(titleView)。
  const start = src.indexOf('if (noteFirst) {', src.indexOf('private fun card('));
  const end = src.indexOf('\n    } else {', start);
  const branch = src.slice(start, end);
  assert.match(branch, /addView\(\s*noteView[\s\S]*?addView\(titleView/, 'note 先于标题加入卡头');
});
