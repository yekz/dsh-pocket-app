// 原生工具卡守卫：专用卡（diff / read）只画卡；通用 IO 是一张带分割线、限高可滚的卡。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const view = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');
const readRender = readFileSync(new URL('app/src-tauri/android/native/ReadRender.kt', root), 'utf8');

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

test('Row 有专用卡字段，替换 IO 时先撤掉旧块', () => {
  assert.match(view, /var card: TextView\? = null/, 'Row 要有专用卡字段');
  const helper = bodyOf(view, 'private fun useSpecialCard(row: Row)');
  assert.match(helper, /removeView\(/, '撤掉旧 IO 视图');
  assert.match(helper, /ioIn = null/, '输入引用要清空');
  assert.match(helper, /ioOut = null/, '输出引用要清空');
  assert.match(helper, /card = addIoBlock/, '专用卡要加进 detail');
});

test('历史渲染：diff 与 read 只画专用卡，不建输入块', () => {
  const body = bodyOf(view, 'private fun addToolRow(');
  assert.match(body, /if \(!hasDiff && !hasRead\) addIoCard\(this\)/, '只有通用工具才建 IO 卡');
  assert.doesNotMatch(body, /ioIn = addIoBlock/, '通用 IO 不再单独建输入块');
  assert.match(body, /useSpecialCard\(row\)/, '专用卡替换');
  assert.match(body, /row\.card\?\.text = renderDiff\(diff\)/, 'diff 写进专用卡');
  assert.match(body, /ReadRender\.render\(/, 'read 写进专用卡');
  assert.match(body, /setDiff\(row\.dur, diff\)/, '行尾仍标增删行数');
});

test('实时结果：diff/read 撤掉流式输入块，只留专用卡', () => {
  const body = bodyOf(view, 'private fun handleToolResult(');
  assert.match(body, /ReadRender\.parse\(/, '实时结果要识别 read 信封');
  assert.match(body, /useSpecialCard\(row\)/, '结果落地时替换 IO 块');
  assert.match(body, /if \(!hasDiff && !hasRead\) row\.ioIn\?\.text = renderToolInput\(/, '通用工具才画输入');
});

test('流式落盘：已有专用卡的行不再刷输入块', () => {
  const body = bodyOf(view, 'private fun flushLiveTurn(');
  assert.match(body, /row\.card == null/, '流式刷新要跳过专用卡行');
});

test('ReadRender 解析读取信封：路径头、行号、长文中段折叠', () => {
  assert.match(readRender, /object ReadRender/, '读取渲染单独成文件');
  assert.match(readRender, /<path>/, '解析 path 元素');
  assert.match(readRender, /<content>/, '解析 content 元素');
  assert.match(readRender, /其余/, '中段折叠要有中文说明');
  assert.match(readRender, /JsonHighlight\.render/, 'json 用 JSON 高亮');
  assert.match(readRender, /CodeHighlight\.render/, '代码用语言高亮');
  assert.match(readRender, /monospace/, '整卡等宽');
});

test('通用 IO 是一张卡：圆角描边 + 中间分割线 + 两块限高内部滚动', () => {
  const card = bodyOf(view, 'private fun addIoCard(');
  assert.match(card, /Theme\.rounded\(/, '卡要有圆角描边背景');
  assert.match(card, /lineStrong/, '描边 / 分割线用主题线色');
  assert.match(card, /addView\(/, '分割线要加进卡容器');
  const section = bodyOf(view, 'private fun addIoSection(');
  assert.match(section, /maxHeight/, '每块有最大高度');
  assert.match(section, /ScrollingMovementMethod/, '超出时内部滚动');
});
