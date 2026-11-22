// 历史子工具不该再画通用扳手图标：↳ 前缀 + 竖线已表达层级，扳手是多余的第二重提示。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const view = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');

function bodyOf(signature) {
  const start = view.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数：' + signature);
  const open = view.indexOf('{', start + signature.length);
  let depth = 0;
  for (let i = open; i < view.length; i += 1) {
    if (view[i] === '{') depth += 1;
    else if (view[i] === '}') {
      depth -= 1;
      if (depth === 0) return view.slice(open, i + 1);
    }
  }
  throw new Error('函数没有闭合：' + signature);
}

test('addRow 支持无图标占位，默认仍画图标', () => {
  const body = bodyOf('private fun addRow(');
  assert.match(view, /showIcon: Boolean = true/, 'addRow 要有 showIcon 开关');
  assert.match(body, /if \(showIcon\) Glyphs\.Tool\(/, '普通工具仍画扳手');
  assert.match(body, /else View\(activity\)/, '关掉时用空占位保持三栏对齐');
});

test('历史子工具不画扳手图标，但保留 ↳ 前缀与竖线', () => {
  const body = bodyOf('private fun addToolRow(');
  assert.match(body, /showIcon = !isSub/, '子工具要关掉图标');
  assert.match(body, /if \(isSub\) "↳ " \+ toolTitle\(name\)/, '↳ 前缀保留');
  assert.match(body, /if \(isSub\) \{[\s\S]{0,200}?setBackgroundColor\(palette\.line\)/, '竖线保留');
});
