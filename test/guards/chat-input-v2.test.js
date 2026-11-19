import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const chat = () => read('app/src/chat.jsx');
const css = () => read('app/src/style.css');

/**
 * 原生聊天输入区改造守卫（CopilotKit v2 原生 slot 替换自造 ChatToolbar）。
 * 用户 m13621/m13630/m13878/m13895/m13896 提的 8 点全部落在这里，
 * 防止改回去或回归。每条断言对应用户可见的一点。
 */

// ① 用 CopilotKit v2 原生输入区，不再自造 ChatToolbar
test('chat.jsx 用 CopilotChat 的 input slot，不再渲染自造 ChatToolbar', () => {
  const c = chat();
  assert.match(c, /from '@copilotkit\/react-core\/v2'/, '要从 v2 入口导入');
  assert.match(c, /CopilotChatInput/, '要引入框架原生输入组件');
  assert.match(c, /\binput=/, 'CopilotChat 要传 input slot');
  assert.doesNotMatch(c, /<ChatToolbar\b/, '自造 ChatToolbar 必须移除');
});

// ② 加号菜单：命令 / 图片 / 文件，走框架 toolsMenu 的嵌套 items
test('加号菜单用 toolsMenu 提供命令/图片/文件三个入口', () => {
  const c = chat();
  assert.match(c, /toolsMenu\s*=/, '要把菜单传给框架');
  for (const label of ['命令', '图片', '文件']) {
    assert.match(c, new RegExp(`label:\\s*['\"]${label}['\"]`), `菜单要含「${label}」`);
  }
});

// ③ 附件：用框架附件队列（attachments 配置），附件进输入框且发后显示在消息流
test('附件走框架 attachments 配置，不再手工 base64 注入', () => {
  const c = chat();
  assert.match(c, /attachments\s*=\s*\{/, 'CopilotChat 要开 attachments');
  assert.match(c, /enabled:\s*true/, '附件队列要启用');
  assert.doesNotMatch(c, /pendingRef/, '手工 base64 待发队列要移除');
  assert.doesNotMatch(c, /createAttachmentFetch/, '手写 fetch 注入要移除（框架自带 content-part 注入）');
});

// ④ 底栏留白：输入区预留下方空间，不被底栏盖住
test('输入区预留底部空间（bottomAnchored + 安全区）', () => {
  const c = chat();
  assert.match(c, /bottomAnchored/, '输入区要开 bottomAnchored 留白');
  const s = css();
  assert.match(s, /--safe-bottom/, '底部留白要用安全区变量');
  assert.match(s, /chat-panel[\s\S]{0,400}padding-bottom/, 'chat 面板要留出底部 padding');
});

// ⑤ 消息间距压缩到 12px
test('消息间距压缩到 12px（覆盖框架默认 40px）', () => {
  const s = css();
  assert.match(s, /copilot-user-message/, '要覆盖用户消息的框架样式');
  assert.match(s, /padding-top:\s*12px/, '消息顶部间距要压到 12px');
});

// ⑥ 用户消息 Claude 风格气泡
test('用户消息是 Claude 风格气泡（浅 #eae6dc / 深 #34312d，圆角 16）', () => {
  const s = css();
  assert.match(s, /copilot-user-message/, '气泡样式挂在用户消息上');
  assert.match(s, /#eae6dc/i, '浅色气泡底色');
  assert.match(s, /#34312d/i, '深色气泡底色');
  assert.match(s, /border-radius:\s*16px/, '气泡圆角 16');
});

// ⑦ 模型选择器：输入区旁显示当前模型，点击切换
test('模型选择器显示当前模型并支持切换', () => {
  const c = chat();
  assert.match(c, /ModelChip/, '要有模型 chip 组件');
  assert.match(c, /listModels\(\)/, '模型列表来自能力端点');
  assert.match(c, /selectModel\(/, '点击要切换模型');
});

// ⑧ 免责声明换成性能条（tok/s · 缓存命中 · 上下文）
test('免责声明换成性能条，显示速度/缓存命中/上下文', () => {
  const c = chat();
  assert.match(c, /PerfBar|MetricsBar/, '要有性能条组件');
  assert.match(c, /disclaimer\s*[:=]/, '性能条挂到 disclaimer slot');
  assert.match(c, /tok\/s/, '显示 token 速度');
  assert.match(c, /缓存/, '显示缓存命中');
  assert.match(c, /上下文/, '显示上下文占用');
});

// ⑩ 浮层容器不能对无障碍隐藏：里面有模型切换、提问卡等可交互控件。
//    真机坐实：aria-hidden 会让 uiautomator 读不到这些控件，视障用户也无法操作。
test('输入区浮层容器不设 aria-hidden', () => {
  const c = chat();
  const anchor = c.match(/className="chat-input-anchor"[^>]*>/);
  assert.ok(anchor, '要有浮层容器');
  assert.doesNotMatch(anchor[0], /aria-hidden/, '浮层里有可交互控件，不能 aria-hidden');
});

// ⑪ 性能条不被底栏遮住：底栏 40dp，输入区要靠 chat-panel 的 padding 顶上去。
//    真机坐实：性能条曾落在 [62,1768][1019,1854]，底栏从 y=1789 起，重叠 65px；
//    原 42px 留白不够，需 ≥60px 才盖得住 40dp 底栏。
test('性能条避开原生底栏（底栏留白足够高且被输入区使用）', () => {
  const s = css();
  const rootBlock = s.match(/\.chat-root\s*\{[^}]*--chat-foot-space[^}]*\}/);
  assert.ok(rootBlock, 'chat-root 要定义底栏留白变量');
  const m = rootBlock[0].match(/--chat-foot-space:\s*calc\(var\(--safe-bottom\)\s*\+\s*(\d+)px\)/);
  assert.ok(m, '留白变量要写成 calc(安全区 + 底栏高度)');
  assert.ok(Number(m[1]) >= 60, `底栏留白要盖住 40dp 底栏，当前 ${m[1]}px 太小`);
  assert.match(s, /chat-panel[\s\S]{0,200}padding-bottom:\s*var\(--chat-foot-space\)/,
    '输入区面板要用该变量留白');
});

// ⑨ 夜间模式：CopilotKit 只认 .dark class，与系统偏好同步
test('夜间模式同步 .dark class 给 CopilotKit', () => {
  const c = chat();
  assert.match(c, /prefers-color-scheme:\s*dark/, '要读系统深色偏好');
  assert.match(c, /classList\.toggle\(\s*['\"]dark['\"]/, '要切换 html 的 .dark class');
  assert.match(c, /addEventListener\(\s*['\"]change['\"]/, '要监听偏好变化');
});

// ⑫ 模型 chip 必须真机可见：挂在 disclaimer 区（性能条），不放进会折叠的 fixed 浮层。
//    真机坐实：模型 chip 放在 .chat-input-anchor（position:fixed，嵌在高度被消息撑开的
//    .chat-root 内）时 bounds 全是 [0,0][0,0]，uiautomator 读不到、用户也看不见；
//    同一位置的 disclaimer 槽（性能条）真机可见 [62,894][1019,979]。
test('模型 chip 挂在可见的 disclaimer 区，不放在折叠的 fixed 浮层', () => {
  const c = chat();
  const perfBar = c.match(/function PerfBar\([^)]*\)\s*\{[\s\S]*?\n\}/);
  assert.ok(perfBar, '要有 PerfBar 组件');
  assert.match(perfBar[0], /<ModelChip/, '模型 chip 必须渲染在 PerfBar（disclaimer 区）内');
  assert.match(c, /disclaimer=\{[\s\S]{0,160}capabilities/,
    'disclaimer 渲染函数要把 capabilities 传给 PerfBar');
  const uses = c.match(/<ModelChip\b/g) || [];
  assert.equal(uses.length, 1, '模型 chip 只能在一处渲染（避免重复和浮层残留）');
});
