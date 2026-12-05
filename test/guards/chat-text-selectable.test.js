// 会话正文可选中守卫：助手正文必须能长按选择/复制，链接点击也要保留。
//
// 之前 Markdown.flushOut 用 Theme.text 建TextView，从不 setTextIsSelectable；
// 含链接段落还挂 LinkMovementMethod 抢走长按手势，于是助手回答整段不能复制。
// 这条守卫钉住：正文段落走 selectableText，含链接时不用 LinkMovementMethod。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const NATIVE = resolve(ROOT, 'app/src-tauri/android/native');
const MD = readFileSync(resolve(NATIVE, 'Markdown.kt'), 'utf8');

test('Markdown 正文段落必须可选中复制', () => {
  const at = MD.indexOf('fun flushOut()');
  assert.ok(at !== -1, 'Markdown.kt 必须有 flushOut()');
  const body = MD.slice(at, at + 900);
  assert.ok(
    /Theme\.selectableText\(/.test(body),
    'flushOut 必须用 Theme.selectableText 创建正文 TextView，否则助手回答无法长按复制',
  );
});

test('链接点击与长按选择共存：不用 LinkMovementMethod 抢手势', () => {
  const at = MD.indexOf('fun enableLinks(');
  assert.ok(at !== -1, 'Markdown.kt 必须有 enableLinks()');
  const body = MD.slice(at, at + 900);
  assert.ok(
    !body.includes('LinkMovementMethod.getInstance()'),
    'enableLinks 不能用 LinkMovementMethod，它会抢走 TextView 的长按选择手势',
  );
  assert.ok(
    /setOnTouchListener|OnTouchListener|ClickableSpan/.test(body),
    'enableLinks 必须给可点链接保留点击处理，不能只删 MovementMethod',
  );
  assert.ok(
    /selectionStart|selectionEnd/.test(body),
    '长选出选择区后抬手不能误触发链接点击，须认选择区状态',
  );
});
