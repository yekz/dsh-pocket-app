// 守卫：4 项能力的前端接线原本落在 React 聊天页（能力客户端/附件注入/工具条/提问卡）。
// 该页面整段退役后，UI 部分改为删除态断言；lib 侧能力端点与提问桥仍然在跑，
// 下面这些断言原样保留，防止删除页面时误伤后端能力。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const exists = (p) => existsSync(new URL(`../../${p}`, import.meta.url));

test('聊天页能力 UI 文件已删除', () => {
  for (const file of ['app/src/capabilities.js', 'app/src/ipc-fetch.js']) {
    assert.equal(exists(file), false, `${file} 不应存在`);
  }
});

test('工具条 / 提问卡 / 命令结果 / 模型 chip 样式已删除', () => {
  const css = read('app/src/style.css');
  for (const cls of [
    '.chat-toolbar',
    '.chat-question-card',
    '.chat-command-result',
    '.chat-model-chip',
  ]) {
    assert.doesNotMatch(css, new RegExp(cls.replace('.', '\\.')), `${cls} 样式应随聊天页一起删除`);
  }
});

test('主进程不再挂载聊天页，视图配置不再导出会话线程工具', () => {
  const main = read('app/src/main.js');
  assert.doesNotMatch(main, /import\(['"]\.\/chat\.jsx['"]\)/, '不得再动态 import chat.jsx');
  assert.doesNotMatch(main, /chatUnmount/, '不得再维护聊天页卸载引用');
  assert.doesNotMatch(read('app/src/chat-config.js'), /threadIdOf/, 'threadIdOf 只服务已删除的聊天页');
});

test('原生发送自己构造 content part（文本+图片）', () => {
  const send = read('lib/native/send.mjs');
  assert.match(send, /const content = \[\.\.\.images\]/, '图片先进入 content 数组');
  assert.match(send, /content\.push\(\{ type: 'text', text: rawText \}\)/, '纯文本也走 content-part 数组');
  assert.match(send, /payload: \{ sessionId, content, mode: selectedMode, requestId: rpcId \}/, '宿主按 content part + mode 形状收消息');
});

test('index 接了能力端点与提问卡收集器', () => {
  const idx = read('lib/index.js');
  assert.match(idx, /createCapabilitiesHandler/, '构造能力 handler');
  assert.match(idx, /createQuestionBridge/, '构造提问桥');
  assert.match(idx, /nativeCapabilities/, '原生能力端点接入 service');
});

test('提问钩子必须挂住请求：传 next 且带 global:true', () => {
  const idx = read('lib/index.js');
  // 宿主 user-questions/request 是 waterfall：订阅者返回 undefined 会被当成答案，
  // 工具随即读 undefined.answers 崩掉（真机坐实）。所以回调必须把 next 交给提问桥，
  // 由桥返回一个挂起的 Promise；且要 global 才能在任意会话上生效。
  const call = idx.match(/ctx\.on\(\s*'user-questions\/request'[\s\S]{0,240}?\);/);
  assert.ok(call, '必须订阅 user-questions/request');
  assert.match(call[0], /Bridge\.onRequest\([^)]*next/, '回调必须把 next 交给提问桥');
  assert.match(call[0], /global:\s*true/, '必须带 global:true');
});

test('手机答完要撤掉桌面那发转发，否则提问卡留在回复里', () => {
  const bridge = read('lib/question-bridge.mjs');
  assert.match(bridge, /cancelForwarded/, '提问桥必须支持注入撤转发回调');
  assert.match(bridge, /requestRef/, '挂起项必须留请求对象引用');

  const idx = read('lib/index.js');
  assert.match(idx, /createQuestionBridge\(\{[\s\S]{0,200}?cancelForwarded/, '装配层必须注入撤转发回调');
  assert.match(idx, /pendingRemoteEvents/, '按请求对象认回网关挂起的那一发');
  assert.match(idx, /cancelRemoteEvent/, '调网关撤回那一发');
});
