// 信息架构守卫：本地壳只有「会话页 + 设置页」两层，抽屉从底部进出、推送式展开。
// 依据 docs/方案/2026-11-14-手机端信息架构.md。这些都是纯前端约定：
// 断了不会报错，只会把「首页 / 设置 / 抽屉」重新搅成一团。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const html = read('app/index.html');
const main = read('app/src/main.js');
const css = read('app/src/style.css');

/** 从开标签截到与之配对的闭标签（section 可以嵌套，按深度配）。 */
function block(src, openTag, tagName) {
  const start = src.indexOf(openTag);
  assert.ok(start !== -1, `找不到 ${openTag}`);
  const re = new RegExp(`</?${tagName}\\b[^>]*>`, 'g');
  re.lastIndex = start;
  let depth = 0;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (m[0].startsWith('</')) {
      depth -= 1;
      if (depth === 0) return src.slice(start, m.index + m[0].length);
    } else {
      depth += 1;
    }
  }
  return src.slice(start);
}

test('没有空态首页：本地壳只剩会话页与设置页两块视图', () => {
  assert.doesNotMatch(html, /id="home"/, '空态首页 #home 要删掉，空态画在会话页里');
  assert.doesNotMatch(html, /id="homeResume"|id="homeBrowse"/, '旧首页的两个按钮要跟着删');
  assert.match(html, /<section id="session" class="view session-view">/, '会话页是默认视图');
  assert.match(html, /<section id="settings" class="view settings-view" hidden>/, '设置页默认收起');
  assert.ok(html.indexOf('id="session"') < html.indexOf('id="settings"'), '会话页在前，App 打开就落这里');
});

test('设置页是独立视图：顶部有返回会话的入口，右侧保留扫码添加', () => {
  const settings = block(html, '<section id="settings"', 'section');
  assert.match(settings, /id="settingsBack"/, '设置页顶部要有返回键');
  assert.match(settings, /id="scanBtn"[^>]*aria-label="扫码添加"/, '扫码添加留在设置页顶部右侧');
  assert.match(settings, /id="verLine"/, '版本号跟着设置页');
  assert.match(settings, /id="updBtn"/, '检查更新跟着设置页');
  assert.match(main, /#settingsBack'\)\?\.addEventListener\('click', closeSettings\)/, '返回键绑 closeSettings');
  assert.match(main, /function openSettings\(/, 'openSettings 必须存在');
  assert.match(main, /function closeSettings\(/, 'closeSettings 必须存在');
  assert.match(main, /function openSettings\(\) \{[^}]*closeDrawer\(\)[^}]*showView\('settings'\)/, '设置只能从抽屉进来');
});

test('抽屉底部固定两个入口：设置与添加电脑，三级列表结构不动', () => {
  const drawer = block(html, '<aside id="drawer"', 'aside');
  const bodyAt = drawer.indexOf('id="drawerBody"');
  const footAt = drawer.indexOf('class="drawer-foot"');
  assert.ok(bodyAt !== -1, '抽屉要有三级列表容器');
  assert.ok(footAt !== -1, '抽屉要有底部入口区');
  assert.ok(footAt > bodyAt, '入口区要在列表之后（固定贴底）');
  const foot = drawer.slice(footAt);
  assert.match(foot, /id="drawerSettings"/, '左：设置');
  assert.match(foot, /id="drawerAdd"/, '右：添加电脑');
  assert.match(foot, /设置/, '设置入口要有可见文字');
  assert.match(foot, /添加电脑/, '添加入口要有可见文字');
  assert.doesNotMatch(drawer.slice(0, bodyAt), /id="drawerSettings"/, '设置入口只在底部，抽屉头部不留第二个');
  assert.match(main, /#drawerSettings'\)\?\.addEventListener\('click', openSettings\)/, '抽屉的设置走 openSettings');
  assert.match(main, /#drawerAdd'\)\?\.addEventListener\('click', addComputer\)/, '添加电脑走扫码流程');
  assert.match(main, /function addComputer\(\) \{[^}]*startScan\(\)/, 'addComputer 打开扫码');
  assert.match(main, /function renderDrawer\(/, '三级列表由 renderDrawer 画');
  assert.match(main, /drawer-session/, '三级列表的会话行样式不变');
});

test('showView 只认会话页与设置页，旧 home 分支清零', () => {
  const start = main.indexOf('function showView(');
  assert.ok(start !== -1, '视图切换集中在 showView');
  const body = main.slice(start, main.indexOf('\n}', start));
  assert.match(body, /'session'/, 'showView 要处理会话页');
  assert.match(body, /'settings'/, 'showView 要处理设置页');
  assert.doesNotMatch(body, /'home'/, 'showView 里不许再有 home 分支');
  assert.doesNotMatch(main, /showView\('home'\)/, '没有地方再切到首页');
  assert.doesNotMatch(main, /#home\b/, 'main.js 不再引用 #home');
  assert.match(html, /id="sessionPick"/, '会话页空态要有「选择电脑」');
  assert.match(main, /#sessionPick'\)\?\.addEventListener\('click', openDrawer\)/, '「选择电脑」打开抽屉');
  assert.doesNotMatch(html, /removeChild\(.*home/, '空态不是独立视图，别留旧渲染痕迹');
});

test('抽屉是推送式：正文整体位移，不是只盖一层暗色遮罩', () => {
  assert.match(css, /--drawer-w:\s*min\(80vw,\s*320px\)/, '抽屉宽度由 --drawer-w 统一');
  assert.match(css, /\.drawer \{[^}]*width:\s*var\(--drawer-w\)/, '抽屉宽度用变量');
  const start = css.indexOf('body.drawer-open');
  assert.ok(start !== -1, '打开抽屉时根容器要加 drawer-open 类');
  const rule = css.slice(start, css.indexOf('}', start));
  assert.match(rule, /translateX\(var\(--drawer-w\)\)/, '抽屉打开时正文必须平移让位');
  assert.match(rule, /\.topbar/, '顶栏跟着平移');
  assert.match(rule, /\.page|\.view/, '视图（含底栏）跟着平移');
  assert.match(css, /transition:\s*transform \.2s cubic-bezier\(\.2,\s*\.7,\s*\.3,\s*1\)/, '位移要有 200ms 缓动');
  assert.doesNotMatch(css, /\.drawer-mask \{[^}]*rgba\(0,\s*0,\s*0/, '不再用暗色遮罩');
  assert.match(main, /document\.body\.classList\.add\('drawer-open'\)/, '打开抽屉给 body 加类');
  assert.match(main, /document\.body\.classList\.remove\('drawer-open'\)/, '关抽屉去掉类');
});

test('嵌入模式已退役：本地壳不再有 iframe 池或第二套顶栏', () => {
  assert.doesNotMatch(html, /id="stage"/, 'iframe 池容器要删掉');
  assert.doesNotMatch(html, /id="embedBar"/, '嵌入模式的独立顶栏要删掉');
  assert.doesNotMatch(html, /id="embedToggle"/, '嵌入模式开关要删掉');
  assert.match(html, /class="mode-note"/, '设置页要留一行普通模式说明');
  assert.doesNotMatch(main, /pocket\.embedShell/, '本地壳不再读写嵌入开关');
  assert.doesNotMatch(main, /shell-embed\.js/, 'main.js 不再接线 iframe 池');
  assert.doesNotMatch(css, /#stage/, '舞台样式一并删除');
  assert.doesNotMatch(css, /#embedBar/, '浮层底栏样式一并删除');
});

test('记住上次的会话：启动时续上，续不上就留在会话页空态', () => {
  assert.match(main, /const LAST_KEY = 'pocket\.lastSession'/, '只在本机记一台机器 + 一个会话');
  assert.match(main, /function rememberLast\(/, '打开会话时要记住');
  assert.match(main, /rememberLast\(\{ serverId: server\.id, sessionId: sess\.id \}\)/, '记的是机器 id 与会话 id');
  assert.match(main, /function resumeLast\(/, '启动时续上次的会话');
  assert.match(main, /await invoke\('open_session', \{ id: server\.id, sessionId: last\.sessionId \}\)/, '续上就是切换到那个会话');
  const session = block(html, '<section id="session"', 'section');
  assert.match(session, /还没有打开的会话/, '会话页空态要有一句话');
  assert.match(session, /id="sessionPick"/, '空态要有「选择电脑」');
  assert.match(session, /id="footDrawer"/, '空态页脚仍能开抽屉');
  assert.match(css, /\.session-inner \{[^}]*margin:\s*auto/, '空态在会话页里居中，不是独立视图');
});

test('Android 返回键接管：抽屉开关状态同步给原生桥，并暴露关闭钩子', () => {
  const open = main.slice(main.indexOf('function openDrawer('), main.indexOf('function closeDrawer('));
  const close = main.slice(main.indexOf('function closeDrawer('), main.indexOf('function pickSession('));
  // Android 的系统返回由 MainActivity.kt 的 OnBackPressedCallback 接管，它需要知道抽屉开没开；
  // iOS / 桌面没有这颗桥，所以必须 try/catch 兜住，缺桥时不能打断抽屉本身。
  assert.match(open, /try \{[\s\S]{0,160}?window\.PocketUI && window\.PocketUI\.setDrawerOpen\(true\)/, '打开抽屉要告诉原生桥');
  assert.match(close, /try \{[\s\S]{0,160}?window\.PocketUI && window\.PocketUI\.setDrawerOpen\(false\)/, '关闭抽屉要告诉原生桥');
  // 原生侧按返回时调 window.__pocketCloseDrawer，所以本地页必须把它挂到 window 上。
  assert.match(main, /window\.__pocketCloseDrawer = closeDrawer;/, '返回键关闭抽屉的钩子要挂到 window');
});
