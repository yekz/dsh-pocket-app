// 守卫：4 项能力前端接线必须齐——能力客户端/附件注入/工具条/提问卡。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('chat.jsx 接了能力客户端、IPC fetch、框架输入区、提问卡', () => {
  const jsx = read('app/src/chat.jsx');
  // v2 重构：附件走 CopilotKit 框架队列（框架自带 content-part 注入），
  // 不再有自造的 createAttachmentFetch / pendingRef / fileToBase64 / ChatToolbar。
  assert.match(jsx, /import \{ createIpcFetch \}/, '必须引入 IPC fetch 桥');
  assert.match(jsx, /createIpcFetch\(/, '构造 IPC fetch 桥');
  assert.match(jsx, /import \{ createCapabilities \}/, '必须引入能力客户端');
  assert.match(jsx, /createCapabilities\(/, '构造能力客户端');
  assert.match(jsx, /<CopilotChatInput/, '用框架原生输入区');
  assert.match(jsx, /input=\{inputHandler\}/, '把输入区挂到 CopilotChat 的 input slot');
  assert.match(jsx, /attachments=\{\{ enabled: true \}\}/, '启用框架附件队列');
  assert.match(jsx, /<QuestionCards/, '渲染提问卡');
  assert.doesNotMatch(jsx, /createAttachmentFetch/, '不得再手写附件 fetch');
  assert.doesNotMatch(jsx, /pendingRef/, '不得再维护待发附件引用');
  assert.doesNotMatch(jsx, /<ChatToolbar/, '不得再自造工具条');
});

test('加号菜单覆盖命令/图片/文件，模型 chip 贴发送键可切换', () => {
  const jsx = read('app/src/chat.jsx');
  assert.match(jsx, /label:\s*'命令'/, '命令菜单入口');
  assert.match(jsx, /label:\s*'图片'/, '图片入口');
  assert.match(jsx, /label:\s*'文件'/, '文件入口');
  assert.match(jsx, /pickFiles\('image\/\*'\)/, '图片走框架 file input 的 image accept');
  assert.match(jsx, /pickFiles\('\*\/\*'\)/, '文件走框架 file input 的通配 accept');
  assert.match(jsx, /<ModelChip/, '模型 chip 入口');
  assert.match(jsx, /listModels\(/, '拉模型列表');
  assert.match(jsx, /selectModel\(/, '切换模型');
  assert.doesNotMatch(jsx, /fileToBase64/, '附件不得再手工读 base64');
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

test('手机答完要撤掉桌面那发转发，否则提问卡留在回复里', () => {
  const bridge = read('lib/question-bridge.mjs');
  assert.match(bridge, /cancelForwarded/, '提问桥必须支持注入撤转发回调');
  assert.match(bridge, /requestRef/, '挂起项必须留请求对象引用');

  const idx = read('lib/index.js');
  assert.match(idx, /createQuestionBridge\(\{[\s\S]{0,200}?cancelForwarded/, '装配层必须注入撤转发回调');
  assert.match(idx, /pendingRemoteEvents/, '按请求对象认回网关挂起的那一发');
  assert.match(idx, /cancelRemoteEvent/, '调网关撤回那一发');
});


test('提问卡浮在输入框上方，不能排在消息流之前的文档流里', () => {
  const jsx = read('app/src/chat.jsx');
  const css = read('app/src/style.css');
  // 真机坐实：QuestionCards 若作为 .chat-root 的第一个 flex 子元素，会排在
  // CopilotKit 滚动区之外的上方。会话越长 .chat-root 越高（实测 4346px），
  // 卡片的 rect.y 就是 -2507，用户完全看不到。v2 把提问卡/命令结果/模型 chip
  // 都挂进 .chat-input-anchor 浮层容器，由它贴着输入区定位。
  const anchorBody = jsx.match(/className="chat-input-anchor"[\s\S]*?<\/div>/);
  assert.ok(anchorBody, '必须有 .chat-input-anchor 浮层容器');
  assert.match(anchorBody[0], /<QuestionCards/, '提问卡必须挂在浮层容器里');
  assert.match(anchorBody[0], /<CommandResult/, '命令结果也挂在浮层容器里');

  const anchor = css.match(/\.chat-input-anchor\s*\{[^}]*\}/);
  assert.ok(anchor, '必须有 .chat-input-anchor 规则块');
  assert.match(anchor[0], /position:\s*fixed/, '浮层容器必须固定定位，脱离消息流');
  assert.match(anchor[0], /bottom:/, '浮层容器必须贴底，上抬到输入区上方');
  const block = css.match(/\.chat-question-cards\s*\{[^}]*\}/);
  assert.ok(block, '必须有 .chat-question-cards 规则块');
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
