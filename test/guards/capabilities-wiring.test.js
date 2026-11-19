// 守卫：4 项能力前端接线必须齐——能力客户端/附件注入/工具条/提问卡。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('chat.jsx 接了能力客户端、附件 fetch、工具条、提问卡', () => {
  const jsx = read('app/src/chat.jsx');
  assert.match(jsx, /import \{ createAttachmentFetch \}/, '必须引入附件 fetch');
  assert.match(jsx, /createAttachmentFetch/, '包裹 fetch 注入附件');
  assert.match(jsx, /import \{ createCapabilities \}/, '必须引入能力客户端');
  assert.match(jsx, /createCapabilities\(/, '构造能力客户端');
  assert.match(jsx, /<ChatToolbar/, '渲染工具条');
  assert.match(jsx, /<QuestionCards/, '渲染提问卡');
  assert.match(jsx, /pendingRef/, '待发附件引用贯通');
});

test('工具条覆盖模型/命令/图片/文件四种入口', () => {
  const jsx = read('app/src/chat.jsx');
  assert.match(jsx, /选择模型/, '模型下拉入口');
  assert.match(jsx, /命令/, '命令菜单入口');
  assert.match(jsx, /选图片/, '图片入口');
  assert.match(jsx, /选文件/, '文件入口');
  assert.match(jsx, /accept="image\/\*"/, '图片 input');
  assert.match(jsx, /fileToBase64/, '附件读成 base64');
});

test('模型扁平化要带 provider：组的 id 就是宿主 provider 名', () => {
  const jsx = read('app/src/chat.jsx');
  // 宿主 models.list 返回 groups[{id:provider, models:[{id}]}]，模型 id 本身不带 provider 前缀。
  // 扁平化时不把 g.id 带成 provider，切换模型就会把模型 id 当 provider 传，宿主回
  // "Select an available model before sending a message"。
  assert.match(jsx, /provider:\s*g\.id/, '扁平化必须把组 id 记成 provider');
});

test('后端 executor 透传 content parts（文本+图片）', () => {
  const agui = read('lib/agui.mjs');
  assert.match(agui, /export function contentPartsOf/, '必须导出 contentPartsOf');
  assert.match(agui, /contentPartsOf\(input\.messages/, 'executor 用 contentPartsOf');
});

test('index 接了能力端点与提问卡收集器', () => {
  const idx = read('lib/index.js');
  assert.match(idx, /createCapabilitiesHandler/, '构造能力 handler');
  assert.match(idx, /createQuestionBridge/, '构造提问桥');
  assert.match(idx, /aguiCaps: aguiCapsHub/, '能力端点接入 service');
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


test('提问卡浮在输入框上方，不能排在消息流之前的文档流里', () => {
  const jsx = read('app/src/chat.jsx');
  const css = read('app/src/style.css');
  // 真机坐实：QuestionCards 若作为 .chat-root 的第一个 flex 子元素，会排在
  // CopilotKit 滚动区之外的上方。会话越长 .chat-root 越高（实测 4346px），
  // 卡片的 rect.y 就是 -2507，用户完全看不到。必须像命令结果面板那样绝对定位、
  // bottom:100% 浮在工具条上方，并由工具条承载（工具条是唯一贴着屏幕底的锚点）。
  const toolbarBody = jsx.match(/function ChatToolbar[\s\S]*?\nfunction QuestionCards/);
  assert.ok(toolbarBody, '必须有 ChatToolbar 函数');
  assert.match(toolbarBody[0], /<QuestionCards/, '提问卡必须由工具条承载，才能浮在输入框上方');

  const block = css.match(/\.chat-question-cards\s*\{[^}]*\}/);
  assert.ok(block, '必须有 .chat-question-cards 规则块');
  assert.match(block[0], /position:\s*absolute/, '提问卡必须绝对定位');
  assert.match(block[0], /bottom:\s*100%/, '提问卡必须浮在工具条上方');
  assert.match(block[0], /max-height/, '提问卡必须有高度上限才能滚');
});

test('style.css 有工具条与提问卡样式', () => {
  const css = read('app/src/style.css');
  assert.match(css, /\.chat-toolbar/, '工具条样式');
  assert.match(css, /\.chat-question-card/, '提问卡样式');
});

test('命令执行结果要显示出来，不能成功就丢', () => {
  const jsx = read('app/src/chat.jsx');
  // 宿主 commands.execute 会回一段文本（acp-cache 报告能到几 KB）。前端只写日志
  // 等于用户点了命令什么也看不到。必须有结果面板渲染 execution.result.text。
  assert.match(jsx, /commandResult/, '命令结果要有状态');
  assert.match(jsx, /execution\?\.result/, '读取 execution.result');
  assert.match(jsx, /chat-command-result/, '结果面板样式钩子');
  assert.match(jsx, /setCommandResult/, '执行成功后写结果');
});

test('style.css 有命令结果面板样式', () => {
  const css = read('app/src/style.css');
  assert.match(css, /\.chat-command-result/, '命令结果面板样式');
});

test('命令结果面板要向上浮起，不能在文档流里被挤出屏幕', () => {
  const css = read('app/src/style.css');
  // 工具条贴着屏幕底。面板若走文档流向下生长，标题栏留在屏内、正文全在屏外
  // （acp-cache 报告几 KB，用户完全看不到）。必须像菜单一样绝对定位、bottom:100% 向上浮。
  const block = css.match(/\.chat-command-result\s*\{[^}]*\}/);
  assert.ok(block, '必须有 .chat-command-result 规则块');
  assert.match(block[0], /position:\s*absolute/, '面板必须绝对定位');
  assert.match(block[0], /bottom:\s*100%/, '面板必须浮在工具条上方');
  assert.match(block[0], /max-height/, '面板必须有高度上限才能滚');
});
