// 原生字面守卫：字体只能走 Theme 的真实 Typeface，不能靠字符串家族名碰运气。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

const bodyOf = (src, sig) => {
  const s = src.indexOf(sig);
  if (s < 0) return '';
  const e = src.indexOf('\n  }', s);
  return e < 0 ? src.slice(s) : src.slice(s, e);
};

test('原生源码不再用字符串家族名设字面', () => {
  assert.doesNotMatch(nativeSource(), /TypefaceSpan\("(serif|monospace)"/);
});

test('Theme 暴露真实 Typeface 与可保粗细的 FaceSpan', () => {
  const theme = readNative('Theme.kt');
  assert.match(theme, /fun typeface\(/, '一处集中给出 Typeface');
  assert.match(theme, /class FaceSpan/, 'span 用真实 Typeface，不让中文回退成另一套字面');
  assert.match(theme, /Typeface\.create\(/, '保留 paint 原有字重');
});

test('表格单元格走 Theme.text，不裸建 TextView', () => {
  const md = readNative('Markdown.kt');
  const body = bodyOf(md, 'private fun buildTable');
  assert.ok(body.length > 0, 'buildTable 必须存在');
  assert.match(body, /Theme\.text\(/, '单元格用统一字面与行高');
  assert.doesNotMatch(body, /TextView\(context\)/, '裸 TextView 绕开 Theme');
  assert.match(body, /Face\.SANS_BOLD/, '表头粗体也走字面枚举');
});
