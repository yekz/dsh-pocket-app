// 结构守卫：App 只走「原生 webview 加载远程页 + 注入顶底栏」一条路径。
// 嵌入模式（壳页面里 iframe 池）已退役：跨站 iframe 带不上登录凭据，实测停在密码页、
// 输入后白屏。这里守住「不再接回来」——一旦有人把 iframe 池或第二套顶栏加回来，
// 表现是登录又失效、UI 又多一层，不报错但很难查。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('本地页没有 iframe 池、浮层出口与嵌入开关', () => {
  const html = read('app/index.html');
  assert.doesNotMatch(html, /id="stage"/, 'iframe 池容器不能加回来');
  assert.doesNotMatch(html, /id="embedBar"/, '嵌入模式的第二套顶栏不能加回来');
  assert.doesNotMatch(html, /id="embedList"/, '浮层的「电脑」按钮要一起删');
  assert.doesNotMatch(html, /id="embedToggle"/, '嵌入开关不能加回来');
  assert.doesNotMatch(html, /class="mode-note"/, '退役的「普通模式」说明行一并删掉');
  assert.match(html, /设置只有这一个入口/, '设置页用一句说明收尾，别再挂模式开关');
});

test('main.js 不再接线 iframe 池', () => {
  const main = read('app/src/main.js');
  assert.doesNotMatch(main, /from '\.\/shell-embed\.js'/, 'main.js 不再引用退役的 iframe 池纯函数');
  assert.doesNotMatch(main, /planEmbeds\(/, '不再算 iframe 池的容量裁剪');
  assert.doesNotMatch(main, /embedSrc\(/, '不再拼 iframe 地址');
  assert.doesNotMatch(main, /proxyEmbedTargets\(/, '不再筛反代目标');
  assert.doesNotMatch(main, /pocket\.embedShell/, '不再读写嵌入开关的持久化键');
  assert.equal(/postMessage\([^)]*['"]\*['"]/.test(main), false, 'postMessage 不许用通配来源');
});

// 注入方案仍然要用：壳从远程页外面把「切到某个会话」的指令递进去。
// 这段留在 client/index.jsx（网页侧），由 src-tauri 注入，不归 iframe 池。
test('远程页仍暴露切会话钩子，且只认 window.parent', () => {
  const client = read('client/index.jsx');
  assert.match(client, /__dshPocketOpenSession/, '页面必须暴露打开会话的钩子');
  assert.match(client, /event\.source !== globalThis\.parent/, '只认父页发来的消息');
  assert.match(client, /pocket-open-session/, '协议名要与壳侧一致');
});

test('远程页暴露新建会话钩子，走 uiWorkspace.startSession', () => {
  const client = read('client/index.jsx');
  assert.match(client, /__dshPocketNewSession/, '页面必须暴露新建会话的钩子');
  assert.match(
    client,
    /ws\.startSession\(/,
    '新建会话走 uiWorkspace.startSession，不要用 DOM 兜底伪造',
  );
  assert.match(client, /pocket-new-session/, '新建会话的 postMessage 协议名要与壳侧一致');
});

test('CSS 里不再有舞台样式', () => {
  const css = read('app/src/style.css');
  assert.doesNotMatch(css, /#stage/, '#stage 的定位与 iframe 规则要一起删');
});
