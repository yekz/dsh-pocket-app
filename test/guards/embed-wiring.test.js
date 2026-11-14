// 结构守卫：嵌入模式（iframe 池）的接线不能被后续合并静默拆掉。
// 这块一旦断，表现是「切机器又开始重载」——不会报错，只会变慢，很难发现。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('本地页有 stage 与浮层出口，且默认关闭', () => {
  const html = read('app/index.html');
  assert.match(html, /<div id="stage" hidden><\/div>/, 'stage 默认隐藏，由脚本决定何时铺开');
  assert.match(html, /id="embedBar" hidden/, '被 iframe 占满后必须有回列表的出口');
  assert.match(html, /id="embedList"/, '浮层要有「电脑」按钮');
  assert.match(html, /id="embedToggle" class="btn link" hidden/, '开关只在手机上出现');
});

test('main.js 用纯函数算 iframe 池，不自己发明裁剪规则', () => {
  const main = read('app/src/main.js');
  assert.match(main, /from '\.\/shell-embed\.js'/, '必须复用 shell-embed 的纯函数');
  assert.match(main, /planEmbeds\(/, '容量裁剪必须走 planEmbeds');
  assert.match(main, /embedSrc\(/, '带 PIN 换 cookie 必须走 embedSrc');
  assert.equal(/postMessage\([^)]*['"]\*['"]/.test(main), false, 'postMessage 不许用通配来源');
  assert.match(main, /proxyEmbedTargets\(/, 'iframe 只收拿到本机反代端口的机器');
  assert.match(main, /embedSrc\(target\.src/, 'iframe 指向 127.0.0.1 反代，PIN 由反代注入');
});

test('iframe 里的页面能收到父页的切会话消息，且只认 window.parent', () => {
  const client = read('client/index.jsx');
  assert.match(client, /__dshPocketOpenSession/, '页面必须暴露打开会话的钩子');
  assert.match(client, /event\.source !== globalThis\.parent/, '只认父页发来的消息');
  assert.match(client, /pocket-open-session/, '协议名要与壳侧一致');
});

// 嵌入池的 iframe 必须由 CSS 完全接管显示：`#stage` 没有样式时，
// 它就是一个普通 div，iframe 用默认 300×150 直接插在列表上方（真机上表现为一坨黑框）。
test('嵌入舞台与 iframe 的显示由 CSS 接管', () => {
  const css = readFileSync(new URL('../../app/src/style.css', import.meta.url), 'utf8');
  assert.match(css, /#stage\s*\{[^}]*position:\s*fixed/, '#stage 要脱离文档流');
  assert.match(css, /#stage\s*\{[^}]*inset:\s*0/, '#stage 要铺满窗口');
  assert.match(css, /#stage\s+iframe\s*\{[^}]*position:\s*absolute/, 'iframe 要绝对定位铺满舞台');
  assert.match(css, /#stage\s+iframe\.hidden\s*\{[^}]*display:\s*none/, '非当前机器的 iframe 要真正隐藏');
});
