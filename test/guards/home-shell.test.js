// 结构守卫：首页是空态、电脑列表在「设置」里、上次的会话会被记住并自动接上。
// 这三件事都是纯前端约定，断了不报错，只会「打开 App 又回到列表页」。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('首页与设置是两块视图，设置默认收起', () => {
  const html = read('app/index.html');
  assert.match(html, /<section id="home" class="view home-view">/, '首页要在 .page 里');
  assert.match(html, /<section id="settings" class="view" hidden>/, '设置默认隐藏');
  assert.match(html, /id="homeBrowse"/, '空态要能进设置挑电脑');
  assert.match(html, /id="homeResume"/, '有上次的会话时要能一键继续');
  assert.match(html, /id="drawerSettings"/, '设置入口在抽屉里');
  assert.ok(!/id="settingsBtn"/.test(html), '标题行不再放设置按钮');
});

test('上次的会话只记在本地，启动时自动续上', () => {
  const js = read('app/src/main.js');
  assert.match(js, /const LAST_KEY = 'pocket\.lastSession'/, '记忆键是固定的');
  assert.match(js, /function rememberLast\(/, '选会话时要写记忆');
  assert.match(js, /rememberLast\(\{ serverId: server\.id, sessionId: sess\.id \}\)/, 'pickSession 里要记住机器与会话');
  assert.match(js, /function resumeLast\(/, '启动时要能续上次的会话');
  assert.match(js, /await invoke\('open_session', \{ id: server\.id, sessionId: last\.sessionId \}\)/, '续会话走 open_session');
  assert.match(js, /function showView\(name\)/, '视图切换要集中在一个函数里');
});

test('首页空态有样式，不会顶在标题行下面挤成一条', () => {
  const css = read('app/src/style.css');
  assert.match(css, /\.home-view \{[^}]*display: grid/, '首页要居中，不是普通块');
  assert.match(css, /\.home-mark \{/, '空态要有品牌标记');
});
