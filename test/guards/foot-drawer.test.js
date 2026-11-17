import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../../app/index.html', import.meta.url), 'utf8');
const main = readFileSync(new URL('../../app/src/main.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../app/src/style.css', import.meta.url), 'utf8');

test('会话页页脚只有抽屉入口，且是同一个按钮开与关', () => {
  const foot = html.slice(html.indexOf('<footer class="foot session-foot">'), html.indexOf('</footer>'));
  assert.ok(foot.indexOf('id="footDrawer"') !== -1, '会话页页脚必须有抽屉入口');
  assert.equal(foot.indexOf('id="verLine"'), -1, '版本号属于设置页页脚，会话页不放');
  assert.match(main, /#footDrawer'\)\?\.addEventListener\('click', toggleDrawer\)/, '入口点击必须走 toggleDrawer');
  assert.match(main, /function toggleDrawer\(\)/, 'toggleDrawer 必须存在');
  // 开关状态要能反映到无障碍属性上，读屏与自动化都靠它判断抽屉开没开
  assert.match(main, /aria-expanded', 'true'/, '打开抽屉时要把 aria-expanded 置 true');
  assert.match(main, /aria-expanded', 'false'/, '关闭抽屉时要把 aria-expanded 置 false');
});

test('检查更新与版本号合成一行设置项', () => {
  const settings = html.slice(html.indexOf('<section id="settings"'));
  const at = settings.indexOf('id="updBtn"');
  assert.ok(at !== -1, '设置页要有检查更新');
  const row = settings.slice(at, settings.indexOf('</button>', at));
  assert.match(row, /id="verLine"/, '版本号是这一行的右侧值，不另起一行');
  assert.match(row, /class="set-row"/, '整行可点，不再只有右边几个小字');
});

test('线路行：结果列写延迟/不通且不折行，原因在下面一行红字', () => {
  // 踩过三次：长原因撑爆地址列、ms 折行吊在地址下面、「两条线只显示一条」。
  assert.doesNotMatch(css, /\.line-tail/, '旧的三列类名已取消');
  const ms = css.slice(css.indexOf('.lines .line-ms'));
  const msBlock = ms.slice(0, ms.indexOf('}'));
  assert.match(msBlock, /white-space:\s*nowrap/, '结果列（16 ms / 不通）绝不能折行');
  assert.match(css, /\.lines \.line-ms\.bad \{[^}]*var\(--off\)/, '「不通」用警示色');
  // 原因行按设计稿的语法：另起一行、标签列留空，原因落在地址那一列下面
  assert.match(css, /\.lines > div\.bad dd \{[^}]*var\(--off\)/, '原因行用警示色');
  assert.match(css, /\.lines > div\.bad dd \{[^}]*overflow-wrap:\s*anywhere/, '长原因要能折行，别撑爆卡片');
  // 三条线各一行：内网、中转、Tailcat 都要画（m01912 定的称呼）。
  // 旧「公网」改名「中转」，第三条线用协议名 Tailcat 而非「直连」。
  assert.match(main, /label: '内网'/, '内网一行');
  assert.match(main, /label: '中转'/, '中转一行');
  assert.match(main, /label: 'Tailcat'/, 'Tailcat 一行');
  assert.match(main, /if \(s\.lanUrl\) wanted\.push/, '内网有地址就画');
  assert.match(main, /if \(s\.wanUrl\) wanted\.push/, '中转有地址就画');
  assert.match(main, /if \(s\.tailcatUrl\) wanted\.push/, 'Tailcat 有地址就画');
});

test('页脚是单行横条，任何一项都不折行', () => {
  assert.match(css, /\.foot > \* \{ white-space: nowrap; \}/, '页脚子项必须不折行，否则「横屏模式」会断成两行');
});
