// 提问卡视觉守卫：方向 B 分步逐题——进度头 + 16sp 常规正文 + 圆环选项 + 上一题/下一题。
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

test('提问卡按方向 B：进度头 + 正文 16sp 常规字重 + 卡片限高 58%', () => {
  const body = bodyOf('fun questionCard(');
  assert.match(body, /需要你确认/, '有分步进度头');
  assert.match(body, /0\.58f/, '卡片限高按屏高 58%');
  assert.match(body, /Theme\.text\(activity, 16f, palette\.ink, Theme\.Face\.SANS\)/,
    '正文 16sp 常规字重，不再是 20sp 粗体');
});

test('选项行：48dp + 单选圆环 + 强调淡底选中', () => {
  const body = bodyOf('private fun questionOption(');
  assert.match(body, /minimumHeight = Theme\.dp\(activity, 48f\)/, '行高按设计稿 48dp');
  assert.match(body, /Theme\.ring\(/, '选中标记是圆环');
  assert.match(bodyOf('fun questionCard('), /palette\.clayWash/, '选中走强调淡底');
});

test('分步导航：上一题 / 下一题 / 最后一题提交', () => {
  const body = bodyOf('fun questionCard(');
  assert.match(body, /上一题/, '有上一题按钮');
  assert.match(body, /下一题/, '有下一题按钮');
  assert.match(body, /提交/, '最后一题显示提交');
  assert.match(body, /step/, '有当前步骤状态');
});
