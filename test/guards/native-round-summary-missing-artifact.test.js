// 本轮产物里的文件被 revert 删除后，changes 事件仍留着路径，stat 失败给 size=null。
// 这种行点开预览、下载都会 ENOENT。守卫钉死：文件名置灰加删除线，且不挂两个入口。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const chat = readNative('NativeChatView.kt');

function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数：' + signature);
  const open = source.indexOf('{', start + signature.length);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error('函数没有闭合：' + signature);
}

function artifactRow() {
  const card = bodyOf(chat, 'internal fun renderRoundSummary(');
  const at = card.indexOf('for (a in data.artifacts)');
  assert.ok(at > 0, '找不到产物行循环');
  return card.slice(at);
}

test('产物大小缺失的文件名置灰并加删除线', () => {
  const row = artifactRow();
  assert.match(row, /val missing = a\.size == null/, '用 size 判空识别已删除文件');
  assert.match(row, /if \(missing\) palette\.faint else palette\.clayText/, '已删除文件名用灰色');
  assert.match(row, /if \(missing\) \{[\s\S]{0,80}paintFlags = paintFlags or Paint\.STRIKE_THRU_TEXT_FLAG/,
    '已删除文件名加删除线');
});

test('已删除文件名不挂预览点击，保留「已删除」无障碍标签', () => {
  const row = artifactRow();
  const nameAt = row.indexOf('val fileName = Theme.text(');
  assert.ok(nameAt > 0, '找不到文件名 TextView');
  const nameView = row.slice(nameAt, row.indexOf('row.addView(fileName', nameAt));
  const missing = nameView.indexOf('if (missing) {');
  assert.ok(missing > 0, '文件名有已删除分支');
  const preview = nameView.indexOf('setOnClickListener');
  assert.ok(preview > 0, '存在的文件仍可点开预览');
  assert.ok(missing < preview, '已删除分支在预览点击之前，不挂点击');
  assert.ok(nameView.includes('contentDescription = "已删除 $display"'), '已删除有独立无障碍标签');
});

test('已删除文件不画下载按钮', () => {
  const row = artifactRow();
  const dl = row.indexOf('val downloadBtn =');
  assert.ok(dl > 0, '找不到下载按钮');
  const before = row.slice(0, dl);
  assert.match(before, /if \(!missing\) \{/, '下载按钮只在文件存在的分支里创建');
  assert.ok(before.lastIndexOf('if (!missing) {') > before.indexOf('row.addView(fileName'),
    '文件名先入行，下载按钮后入行且同在存在分支');
});
