// 网页模式「本轮总结卡片」的接线守卫。
//
// 这条链路跨三个文件：ipc-fetch 的本地端点白名单 → chat.jsx 在 RUN_FINISHED
// 后取数并渲染卡片 → style.css 的主题化样式。任一段漂移都表现为「卡片不出现」
// 或「样式在深色下看不清」，而各自的单测仍绿。这里读源码文本钉住接线。
//
// 与 test/guards/mobile-css.test.js 同一口径：只认稳定的路径常量与自有
// .chat-round-summary 类名，不依赖构建哈希或第三方 DOM 结构。
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { localPathOf } from '../../app/src/ipc-fetch.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (p) => readFileSync(`${root}/${p}`, 'utf8');
const shim = read('app/src/ipc-fetch.js');
const chat = read('app/src/chat.jsx');
const css = read('app/src/style.css');

/** 取 style.css 里 .chat-round-summary 段落（到下一个顶层注释/选择器之前）。 */
function cardCss() {
  const start = css.indexOf('.chat-round-summary');
  assert.ok(start >= 0, 'style.css 必须有 .chat-round-summary 前缀的卡片样式');
  const tail = css.slice(start);
  const next = tail.indexOf('\n/* ----------', 1);
  return next < 0 ? tail : tail.slice(0, next);
}

test('ipc-fetch 白名单覆盖 round-summary，且保留 AG-UI 前缀常量名', () => {
  assert.match(shim, /const AGUI_PREFIX = '\/__dsh-pocket\/agui\/'/, '保留 AGUI_PREFIX（agui-wiring 守卫依赖此名）');
  assert.match(
    shim,
    /NATIVE_ROUND_SUMMARY_PATH\s*=\s*'\/__dsh-pocket\/native\/round-summary'/,
    '必须声明 round-summary 端点常量，不能散落字面量',
  );
  assert.match(shim, /ALLOWED_PATH_PREFIXES|localPathOf/, '白名单检查必须同时覆盖两个本地端点');
  // createIpcFetch 要改用合并后的白名单，否则常量加了也不会放行。
  const body = shim.slice(shim.indexOf('return async function ipcFetch'));
  assert.match(body, /localPathOf\(url\)/, 'ipcFetch 必须用合并白名单校验 URL');
  assert.doesNotMatch(body, /aguiPathOf\(url\)/, '旧的 AG-UI 专用校验不能继续挡住 round-summary');
});

test('localPathOf 放行 round-summary，仍拒绝无关本地路径', () => {
  assert.equal(
    localPathOf('http://localhost/__dsh-pocket/native/round-summary?token=p'),
    '/__dsh-pocket/native/round-summary',
    'query 要丢掉，避免和 Rust 追加的 ?token= 拼出两个问号',
  );
  assert.equal(localPathOf('http://localhost/__dsh-pocket/agui/run'), '/__dsh-pocket/agui/run');
  assert.throws(() => localPathOf('http://localhost/__dsh-pocket/sessions'), /白名单/);
  assert.throws(() => localPathOf('http://localhost/__dsh-pocket/native/round-summary/../file'), /白名单/);
});

test('ipc-fetch 不手拼 token：鉴权由 Rust 桥 / LineRelay 自动补', () => {
  const body = shim.slice(shim.indexOf('return async function ipcFetch'));
  assert.doesNotMatch(body, /token=/, '本地页拿不到 token 明文，不要往 URL 拼 token');
  assert.match(shim, /Rust|LineRelay/, '注释要写清 token 由转发层自动注入');
});

test('ChatInner 订阅 RUN_FINISHED，经 ipc-fetch 拉摘要并 setState 渲染卡片', () => {
  assert.match(chat, /RUN_FINISHED/, '必须监听一轮结束的权威信号');
  assert.match(chat, /roundSummaryUrl|NATIVE_ROUND_SUMMARY_PATH/, '取数 URL 要指向新端点');
  assert.match(chat, /ipcFetch\(/, '摘要必须走 ipc-fetch，不能直接 fetch（跨站 CORS）');
  assert.match(chat, /setRoundSummary\(/, '拉到摘要后要写状态');
  assert.match(chat, /<RoundSummaryCard[\s>]|<RoundSummaryCard\n/, '消息流末尾要渲染卡片组件');
});

test('RUN_FINISHED 回调只吃结束事件，不把错误态当成功', () => {
  assert.match(chat, /event\?\.type\s*===\s*'RUN_FINISHED'|event\.type\s*===\s*'RUN_FINISHED'/, '按事件类型判一轮结束');
  assert.match(chat, /if \(!.*ok|result\?\.ok|!payload\?\.ok|\.summary/, '回包 ok=false 或缺 summary 时不能画卡');
});

test('RoundSummaryCard 渲染全部字段：耗时 hero / 三数 / token 三段 / Top5 / 产物', () => {
  const start = chat.indexOf('function RoundSummaryCard');
  assert.ok(start >= 0, '必须有 RoundSummaryCard 组件');
  const next = chat.indexOf('\nfunction ', start + 10);
  const card = next < 0 ? chat.slice(start) : chat.slice(start, next);
  for (const field of ['durationMs', 'thoughts', 'tools', 'tokens', 'hitPercent', 'top', 'artifacts', 'round']) {
    assert.ok(card.includes(field), `卡片必须渲染字段 ${field}`);
  }
  assert.match(card, /input|cacheRead|output/, 'token 三段条要有输入 / 缓存 / 输出');
  assert.match(card, /\.slice\(0,\s*5\)|top\.slice/, 'Top5 只取前五');
  assert.match(card, /!= null|!== null|== null/, '缺省 null 的字段要隐藏，不能显示 0');
});

test('产物同时提供查看与下载两种按钮，走现有预览 / 下载端点', () => {
  assert.match(chat, /\/__dsh-pocket\/preview/, '查看按钮指向 artifact-preview 的 PREVIEW 端点');
  assert.match(chat, /\/__dsh-pocket\/file/, '下载按钮 FILE_DOWNLOAD_PATH');
  assert.match(chat, /aria-label=[{\s]*['"`]查看/, '查看按钮要有可读标签');
  assert.match(chat, /aria-label=[{\s]*['"`]下载/, '下载按钮要有可读标签');
  assert.match(chat, /<a\s/, '查看是链接（眼睛）');
  assert.match(chat, /<button\s/, '下载是按钮');
});

test('卡片样式走 .chat-round-summary 前缀与 CSS 变量，不写死色值、不悬浮遮挡', () => {
  const block = cardCss();
  assert.match(block, /\.chat-round-summary \{/, '要有卡片根选择器');
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b|rgba?\(/, '颜色只能取主题变量，不许写死色值');
  assert.doesNotMatch(block, /position:\s*(absolute|fixed)/, '卡片在消息流末尾占文档流，不能浮层遮挡');
  const colors = [...block.matchAll(/(?:color|background|border(?:-color)?|box-shadow)\s*:\s*([^;]+);/g)]
    .map((m) => m[1].trim());
  assert.ok(colors.length > 0, '卡片要有可见的颜色声明');
  for (const value of colors) {
    assert.match(value, /var\(--(paper|surface|surface-2|ink|ink-2|muted|faint|line|line-strong|clay|clay-deep|clay-wash|lan|relay|wan|tailcat|off|shadow)\)/,
      `颜色声明必须引用 app/src/style.css :root 的 token：${value}`);
  }
});

test('卡片挂在消息区末尾，不与旧悬浮卡共用同一份 DOM', () => {
  const inner = chat.slice(chat.indexOf('function ChatInner'));
  assert.ok(inner.indexOf('<RoundSummaryCard') > inner.indexOf('<CopilotChat'), '卡片渲染在 CopilotChat 之后');
  assert.match(css, /\.chat-round-summary\s*\{[^}]*overflow:\s*hidden/s, '卡片自身收口，不给消息流撑破宽度');
});
