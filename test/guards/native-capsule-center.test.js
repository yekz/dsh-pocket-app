// 底栏胶囊两行内容上下居中。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const foot = () => readNative('FootBarView.kt');

test('胶囊两行都按中线对齐', () => {
  const src = foot();
  assert.match(src, /capsule = LinearLayout\(activity\)[\s\S]{0,400}?gravity = Gravity\.CENTER/,
    '胶囊整体内容居中');
  assert.match(src, /countsRow = LinearLayout[\s\S]{0,80}?gravity = Gravity\.CENTER_VERTICAL/,
    '计数行垂直居中');
});
