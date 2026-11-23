// 工具输入/输出高亮接线守卫：NativeChatView 必须把 JsonHighlight / CodeHighlight 接进工具卡。
// Kotlin 行为靠 MuMu 真机验证；这里钉住接线形状，防止改回纯文本。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const src = nativeSource();
const bodyOf = (sig) => {
  const s = src.indexOf(sig);
  if (s < 0) return '';
  const e = src.indexOf('\n  }', s);
  return e < 0 ? src.slice(s) : src.slice(s, e);
};
const toolInput = () => bodyOf('fun renderToolInput(');
const toolOutput = () => bodyOf('fun renderToolOutput(');
// 流式工具输入刷新抽到 ChatTurnRenderer.refreshToolRows。
const flush = () => bodyOf('fun refreshToolRows(');
// 结果渲染已收口到 applyToolResult；handleToolResult 只负责取数与选行。
const result = () => bodyOf('private fun applyToolResult(');

test('NativeChatView 引用两个高亮组件', () => {
  assert.ok(/JsonHighlight\.render\(/.test(src), '工具输入要走 JsonHighlight.render');
  assert.ok(/JsonHighlight\.renderAuto\(/.test(src), '工具输出要走 JsonHighlight.renderAuto 判定');
  assert.ok(/CodeHighlight\.extractCode\(/.test(src), 'run_code 要抽 code 字段');
  assert.ok(/CodeHighlight\.render\(/.test(src), 'run_code 代码要高亮');
});

test('renderToolInput 按工具类型分流：代码走 typescript，其余走 JSON', () => {
  const f = toolInput();
  assert.ok(f.length > 0, 'renderToolInput 必须存在');
  assert.ok(f.includes('CodeHighlight.extractCode('), '要识别 run_code 的 code 字段');
  assert.ok(f.includes('CodeHighlight.render('), 'run_code 走代码高亮');
  assert.ok(f.includes('typescript'), '代码语言标签是 typescript');
  assert.ok(f.includes('JsonHighlight.render('), '其余工具输入走 JSON 高亮');
});

test('flushLiveTurn 与统一结果入口都走 renderToolInput', () => {
  assert.ok(flush().includes('renderToolInput('), 'flushLiveTurn 输入必须高亮');
  assert.ok(result().includes('renderToolInput('), '落盘结果输入必须高亮');
  assert.doesNotMatch(flush(), /ioIn\?\.text = args/, '不得再把原始 args 直接写进输入块');
});

test('工具输出按 JSON 判定上色，不再直接塞纯文本', () => {
  assert.ok(toolOutput().includes('renderAuto('), 'renderToolOutput 必须走 renderAuto');
  assert.ok(result().includes('renderToolOutput('), 'handleToolResult 输出必须高亮');
  assert.doesNotMatch(result(), /ioOut\?\.text = when/, '不得再把 when 分支的纯文本直接写进输出块');
});

test('没有流式 delta 的 tool/result 也创建输入/输出块', () => {
  assert.ok(result().includes('addIoCard('), '新建工具行时必须补建 IO 卡，否则高亮无处可写');
});
