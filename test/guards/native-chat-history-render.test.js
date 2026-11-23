// 原生聊天页「历史工具卡按实时口径渲染」守卫。
// 历史回放走 buildActivityRows()，实时流走 ensureTool()；两条路共用同一组渲染原语。
// 同一张 run_code 卡不能退化成「工具 · run_code + 原始 JSON」。这里钉住两者一致。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const chatView = nativeSource();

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

test('历史工具行复用实时渲染管线：标题、语义摘要、入参高亮、输出高亮', () => {
  const body = bodyOf(chatView, 'private fun applyToolResult(');
  for (const call of ['toolPreview(', 'renderToolInput(', 'renderToolOutput(']) {
    assert.ok(body.includes(call), 'applyToolResult 必须调用 ' + call + '，否则 run_code 卡没有高亮');
  }
  assert.ok(body.includes('setDiff('), '带 diff 的工具行要标增删行数');
  const build = bodyOf(chatView, 'private fun addToolRow(');
  assert.ok(build.includes('toolTitle('), '标题由 addToolRow 生成');
});

test('历史工具行不再把原始参数直接塞进输入块', () => {
  const body = bodyOf(chatView, 'private fun applyToolResult(');
  assert.ok(!/addIoBlock\(row\.detail,\s*"输入"\)\.text\s*=/.test(body), '参数必须经 renderToolInput，裸 text 会丢高亮');
});

test('历史里同一次工具调用的结果块合并进调用行，不拆成两张卡', () => {
  const body = bodyOf(chatView, 'private fun addToolRow(');
  assert.ok(body.includes('lastToolRows'), 'addToolRow 要记录同名上一张工具行，结果块按名字合并');
});

test('历史思考行有 body 视图且写完整正文，展开不再是空容器', () => {
  const body = bodyOf(chatView, 'private fun buildActivityRows(');
  const thoughtBranch = body.slice(body.indexOf('"thought" ->'), body.indexOf('"else ->"', body.indexOf('"thought" ->')) > 0 ? body.indexOf('"else ->"', body.indexOf('"thought" ->')) : body.indexOf('        else ->', body.indexOf('"thought" ->')));
  assert.match(thoughtBranch, /addView\(/, 'thought 分支必须往 detail 里加 body 容器');
  assert.match(thoughtBranch, /Markdown\.renderInto\(/, 'thought 分支与正文共用块渲染器');
  assert.match(thoughtBranch, /thinking = true/, 'thought 分支只切换字号与色阶');
  assert.match(thoughtBranch, /row\.bodyContainer = body/, '容器挂到行上供流式续写');
});

test('历史派生给 tool/result 带上输出正文与错误文案', async () => {
  const { deriveTurns, deriveHistory } = await import('../../lib/native/history.mjs');
  const turns = deriveTurns([
    { type: 'tool/result', data: { message: { name: 'run_code', content: [{ type: 'text', text: 'ok' }] }, meta: {} } },
  ]);
  assert.equal(turns[0].blocks[0].output, 'ok', 'tool/result 的 message.content 要落进 output');
  const blocks = deriveHistory([
    { type: 'tool/result', data: { message: { name: 'bash', content: 'boom' }, error: 'exit 1' } },
  ]);
  assert.equal(blocks[0].output, 'boom');
  assert.equal(blocks[0].error, 'exit 1');
});
