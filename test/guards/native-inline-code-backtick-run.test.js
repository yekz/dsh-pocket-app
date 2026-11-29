// 行内码按等长反引号串配对：``a `b` c`` 是整段代码，里面的单反引号才是内容。
// 本仓无 JVM，守卫从 Markdown.kt 抽 INLINE_PATTERN 到 Node 上验证匹配行为。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(
  new URL('../../app/src-tauri/android/native/Markdown.kt', import.meta.url),
  'utf8',
);

/** Kotlin Regex("...") 字符串字面量 → JS RegExp；本模式只含 \\ 转义。 */
function inlineRegex() {
  const at = src.indexOf('INLINE_PATTERN = Regex(');
  assert.notEqual(at, -1, '找不到 INLINE_PATTERN');
  const end = src.indexOf('\n  )', at);
  assert.notEqual(end, -1, 'Regex(...) 没有闭合');
  const literals = [...src.slice(at, end).matchAll(/"((?:\\.|[^"\\])*)"/g)]
    .map((m) => m[1].replace(/\\(.)/g, '$1'));
  assert.ok(literals.length > 0, '没抽到模式字面量');
  return new RegExp(literals.join(''), 'g');
}

test('单反引号仍是行内码', () => {
  const matches = [...'signature: `pub(crate)`'.matchAll(inlineRegex())];
  assert.equal(matches.length, 1);
  assert.equal(matches[0][3], '`');
  assert.equal(matches[0][4], 'pub(crate)');
});

test('双反引号包住单反引号对时，整段是一次行内码', () => {
  const line = 'signature: ``pub { `→` Result<(String, String), String>``.';
  const matches = [...line.matchAll(inlineRegex())];
  assert.equal(matches.length, 1, '嵌套反引号不能把代码段拆开');
  assert.equal(matches[0][3], '``');
  assert.equal(matches[0][4], 'pub { `→` Result<(String, String), String>');
});

test('三反引号包住双反引号时仍然配对', () => {
  const matches = [...'code: ```a ``b`` c```'.matchAll(inlineRegex())];
  assert.equal(matches.length, 1);
  assert.equal(matches[0][3], '```');
  assert.equal(matches[0][4], 'a ``b`` c');
});

test('粗体链接斜体的分组没被行内码挤位', () => {
  const matches = [...'**粗体** [链](url) *斜体*'.matchAll(inlineRegex())];
  assert.equal(matches[0][1], '粗体', '粗体仍是第一组');
  assert.equal(matches[1][7], '链', '链接文字应是第七组');
  assert.equal(matches[1][8], 'url', '链接地址应是第八组');
  assert.equal(matches[2][9], '斜体', '斜体应是第九组');
});

test('inline() 用第一组当反引号串、第二组当代码内容', () => {
  const at = src.indexOf('private fun inline(');
  assert.notEqual(at, -1, '找不到 inline()');
  const body = src.slice(at, src.indexOf('\n  }', at));
  const whenAt = body.indexOf('when {');
  assert.match(body.slice(whenAt, body.indexOf('\n        }', whenAt) + 1), /m\.groupValues\[1\]/, '粗体优先级不变');
  const codeAt = body.indexOf('m.groupValues[3].isNotEmpty()');
  assert.notEqual(codeAt, -1, '行内码应是第三组分支');
  const code = body.slice(codeAt, body.indexOf('\n        }', codeAt) + 1);
  assert.match(code, /m\.groupValues\[4\]/, '第四组应是代码内容');
  assert.match(code, /InlineCodeSpan/, '行内码分支要画码片');
});
