// 提问卡视觉守卫：按 catalog.html P-04 / app.css .qcard 落地——编号选项 + 右对齐提交。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = new URL('../../', import.meta.url);
const sheets = readFileSync(new URL('app/src-tauri/android/native/NativeChatSheets.kt', root), 'utf8');

function bodyOf(signature) {
  const start = sheets.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数：' + signature);
  const open = sheets.indexOf('{', start + signature.length);
  let depth = 0;
  for (let i = open; i < sheets.length; i += 1) {
    if (sheets[i] === '{') depth += 1;
    else if (sheets[i] === '}') {
      depth -= 1;
      if (depth === 0) return sheets.slice(open, i + 1);
    }
  }
  throw new Error('函数没有闭合：' + signature);
}

test('提问卡按设计稿：标签头 + 标题 + 编号选项 + 右对齐提交', () => {
  const body = bodyOf('fun questionCard(');
  assert.match(body, /questionOption\(/, '选项走专门的编号行构建');
  assert.match(body, /qcard-title|20f/, '标题用设计稿的 20sp');
  assert.match(body, /Gravity\.END/, '提交按钮靠右');
  assert.match(body, /questionSubmit\(/, '提交单独构建');
});

test('编号选项：编号徽标 + 正文 + 分隔线 + 选中反色', () => {
  assert.match(sheets, /data class QuestionOption/, '选项视图状态集中');
  const body = bodyOf('private fun questionOption(');
  assert.match(body, /minimumHeight = Theme\.dp\(activity, 56f\)/, '行高按设计稿 56dp');
  assert.match(body, /text = number\.toString\(\)/, '有编号徽标');
  assert.match(body, /setBackgroundColor\(palette\.line\)/, '行底分隔线');
  assert.match(sheets, /palette\.clay/, '选中态走主题色');
});
