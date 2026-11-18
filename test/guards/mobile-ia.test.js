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

test('抽屉底部只有一颗设置图标：添加电脑改去设置页的加号', () => {
  const drawer = block(html, '<aside id="drawer"', 'aside');
  const bodyAt = drawer.indexOf('id="drawerBody"');
  const footAt = drawer.indexOf('class="drawer-foot"');
  assert.ok(bodyAt !== -1, '抽屉要有三级列表容器');
  assert.ok(footAt !== -1, '抽屉要有底部入口区');
  assert.ok(footAt > bodyAt, '入口区要在列表之后（固定贴底）');
  const foot = drawer.slice(footAt);
  assert.match(foot, /id="drawerSettings"/, '底部只留设置');
  assert.match(foot, /aria-label="设置"/, '图标按钮要有可读名字');
  assert.doesNotMatch(foot, /id="drawerAdd"/, '添加电脑不在抽屉里，改去设置页的加号');
  assert.doesNotMatch(foot, /添加电脑/, '抽屉不再有「添加电脑」文字入口');
  assert.doesNotMatch(drawer.slice(0, bodyAt), /id="drawerSettings"/, '设置入口只在底部，抽屉头部不留第二个');
  assert.match(main, /#drawerSettings'\)\?\.addEventListener\('click', openSettings\)/, '抽屉的设置走 openSettings');
  assert.doesNotMatch(main, /function addComputer\(/, 'addComputer 已随抽屉入口一起删掉');
  assert.match(main, /function renderDrawer\(/, '三级列表由 renderDrawer 画');
  assert.match(main, /drawer-session/, '三级列表的会话行样式不变');
});

test('设置页按设计稿排版：返回 / 标题 / 加号一行，电脑分组，设置项一行一件事', () => {
  const settings = block(html, '<section id="settings"', 'section');
  assert.match(settings, /class="set-back"[^>]*>‹ 返回</, '左上角是「‹ 返回」');
  assert.match(settings, /<h1 class="set-title">设置<\/h1>/, '标题居中');
  assert.match(settings, /class="set-add"/, '右上角是圆形加号');
  assert.match(settings, /<p class="set-group">电脑<\/p>/, '机器列表上面有「电脑」分组标签');
  assert.match(settings, /<div class="set-rows">/, '设置项区域独立成块');
  assert.match(settings, /id="updBtn" class="set-row"/, '检查更新是整行可点的设置项');
  assert.match(css, /\.set-title \{[^}]*position: absolute;[^}]*left: 50%/, '标题绝对居中，不被两侧按钮推歪');
  // 设计稿里 .set-row 是普通 flex，右值靠 margin-left:auto 顶到最右（space-between 会在
  // 中间塞进不可控的空隙，行里多于两段时对不齐）
  assert.match(css, /\.set-row-value \{[^}]*margin-left: auto/, '设置项左边标题、右边当前值');
});

test('每台电脑的会话挂在它自己名下，机器行只显示当前线路的延迟', () => {
  assert.match(main, /const group = el\('div', \{ class: `drawer-group/, '一台电脑一个分组容器');
  assert.match(main, /group\.append\(machineHead\)/, '机器行进分组');
  // 工作区（项目）行是折叠开关：点一下收起它下面的会话，计数留在行上
  assert.match(main, /el\('button', \{\s*class: `drawer-ws\$\{folded \? ' fold' : ''\}`/, '工作区跟着机器走，且是可点的折叠行');
  // 折叠只切会话容器的 class，容器始终建好，由 CSS 整块隐藏（不整表重建、不跳过建行）
  assert.match(main, /list\.classList\.toggle\('fold', folded\)/, '折叠只切容器 class，不整表重建');
  assert.match(css, /\.drawer-sess\.fold \{[^}]*display: none/, '收起的项目由 CSS 整块隐藏会话容器');
  assert.match(main, /function metaLines\(server\)/, '机器行右侧画线路读数');
  // 只画当前这条线：两条线各画一行时，用户得自己猜「现在走哪条」，
  // 切网那几秒里两行还都是上一张网的旧读数。
  assert.match(main, /const line = st \? lineOf\(st\) : null/, '线路读数优先取线路状态，会话快照只兜底');
  assert.match(main, /if \(ch === 'relay' \|\| ch === 'wan'\) return \{ label: '中转'/, '中转叫「中转」，旧名 wan 也认');
  assert.match(main, /if \(ch === 'tailcat'\) return \{ label: 'Tailcat'/, '第三条线叫「Tailcat」');
  assert.match(main, /const text = switching \? '切换中'/, '切网中写「切换中」，不留旧数字');
  assert.match(css, /\.drawer-group \{[^}]*border-bottom: 1px solid var\(--line\)/, '分组之间一条细线');
  // 一条线一行：名字贴左、数值贴右，不再用两列 grid。
  assert.match(css, /\.drawer-machine \.dm-meta \{[^}]*display: inline-flex/, '线路读数是一条内联行');
  assert.match(css, /\.drawer-machine \.dm-meta \.dm-line \.v \{[^}]*tabular-nums/, '数值等宽对齐，读数跳动时不抖');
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
  assert.doesNotMatch(html, /class="mode-note"/, '退役的「普通模式」说明行一并删掉');
  assert.match(html, /设置只有这一个入口/, '设置页用一句说明收尾');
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
  assert.match(main, /await invoke\('open_session', \{ id: server\.id, sessionId: viewed\.sessionId \}\)/, '续上就是切换到那个会话');
  const session = block(html, '<section id="session"', 'section');
  assert.match(session, /还没有打开的会话/, '会话页空态要有一句话');
  assert.match(session, /id="sessionPick"/, '空态要有「选择电脑」');
  assert.match(session, /id="footDrawer"/, '空态页脚仍能开抽屉');
  assert.match(css, /\.session-inner \{[^}]*margin:\s*auto/, '空态在会话页里居中，不是独立视图');
});

test('启动续会话可被用户打断：点抽屉或设置后不再把人拽回会话页', () => {
  assert.match(main, /let autoResumeCancelled = false/, '要有取消标志');
  assert.match(main, /function cancelAutoResume\(\)/, '取消函数');
  assert.match(main, /autoResumeTimer = setTimeout\(\(\) => \{[\s\S]{0,200}?if \(!autoResumeCancelled\) void resumeLast\(\);/, '定时续会话前先看有没有被取消');
  const openSettings = main.slice(main.indexOf('function openSettings('), main.indexOf('function closeSettings('));
  assert.match(openSettings, /cancelAutoResume\(\)/, '进设置页就取消自动续会话');
  const openDrawer = main.slice(main.indexOf('function openDrawer('), main.indexOf('function closeDrawer('));
  assert.match(openDrawer, /cancelAutoResume\(\)/, '开抽屉同样取消');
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

test('自动续会话只认「这台设备真看过」的那条，不同步别的设备的当前会话', () => {
  // 用户原话：三台设备同时看不同会话时，启动不该跳到别的设备正在看的会话。
  // 判据：本机自带一份「看过」的记录（机器 id:会话 id → 时间戳），续会话只从这份里挑最新的。
  assert.match(main, /const VIEWERS_KEY = 'pocket\.sessionViewers'/, '本机观看记录要有独立存储键');
  assert.match(main, /function noteViewed\(serverId, sessionId\)/, '看过就记一笔');
  assert.match(main, /function lastViewed\(\)/, '按最近时间挑一条');
  assert.match(main, /function seedViewers\(\)/, '旧版本只留了 lastSession，升级时要补记');
  assert.match(main, /function forgetViewed\(serverId, sessionId\)/, '会话没了要忘掉，别每次启动都失败');

  const resume = main.slice(main.indexOf('async function resumeLast()'), main.indexOf('async function toggleSplit('));
  assert.match(resume, /const viewed = lastViewed\(\);/, '续会话从观看记录取');
  assert.match(resume, /if \(!viewed\) return false;/, '本机没看过就停空态，不自作主张跳走');
  assert.doesNotMatch(resume, /readLast\(\)/, '续会话不能再用 readLast（那是别的设备也会覆盖的全局值）');
  assert.match(resume, /forgetViewed\(viewed\.serverId, viewed\.sessionId\)/, '失败就忘掉这条，下次试更新的');

  const pick = main.slice(main.indexOf('async function pickSession('), main.indexOf('const LAST_KEY'));
  assert.match(pick, /noteViewed\(server\.id, sess\.id\)/, '手动点会话也要记成「看过」');

  const boot = main.slice(main.indexOf('seedViewers();'), main.indexOf('// Rust 侧后台轮询会推线路状态'));
  assert.match(boot, /const viewed = lastViewed\(\);/, '启动时从观看记录里取一条');
  assert.match(boot, /if \(viewed && startView === 'session' && !bootView && !bootServer\)/, '有记录、且落在会话页时才排自动续会话');
  assert.match(boot, /autoResumeTimer = setTimeout/, '仍然延时一拍，留给用户先点设置或抽屉');
});

test('远程页点「设置」必须回到本地设置页，不能被弹回会话', () => {
  // 手机端主 webview 挂不上导航钩子，所以只能真导航回本地页并带 pocket_view。
  // 曾经的 bug：链接用的是远程 origin，服务端不认识这个参数，等于原地刷新远程页——
  // 用户看到的正是「点设置就被跳转回会话」。
  const src = read('app/src-tauri/src/lib.rs');
  assert.match(src, /const APP_PAGE: &str = "http:\/\/tauri\.localhost\/"/, '手机端本地页地址要写死成 Tauri 的 host');
  const link = src.slice(src.indexOf('fn app_link('), src.indexOf('/** 从 App 页地址里认出'));
  assert.match(link, /format!\("\{APP_PAGE\}\?pocket_view=\{view\}"\)/, '手机端链接必须指向本地页');
  assert.doesNotMatch(link, /format!\(\{origin\}\?pocket_view/, '不能用远程 origin 拼参数');

  // 本地页一落地就切设置页，并且在 bootView 存在时不再自动续会话
  assert.match(main, /new URLSearchParams\(location\.search\)\.get\('pocket_view'\)/, '本地页要读 pocket_view');
  assert.match(main, /if \(startView !== 'session'\) cancelAutoResume\(\);/, '落到设置页就取消自动续会话');
  assert.match(main, /if \(viewed && startView === 'session' && !bootView && !bootServer\)/, '不在会话页（或带 pocket_view）时不排自动续会话');
});

test('启动落哪一屏：壳的跳转参数 > 上次退出时的屏 > 会话页', () => {
  const js = read('app/src/main.js');
  assert.match(js, /const VIEW_KEY = 'pocket\.lastView'/, '要记住上次停在哪一屏');
  assert.match(js, /const savedView = \(\(\) => \{ try \{ return localStorage\.getItem\(VIEW_KEY\)/, '启动读回上次那一屏');
  assert.match(js, /savedView === 'settings' \? 'settings' : 'session'/, '上次停在设置页就回设置页');
  assert.match(js, /if \(startView !== 'session'\) cancelAutoResume\(\)/, '停在设置页时不许自动续会话');
  assert.match(js, /if \(viewed && startView === 'session' && !bootView && !bootServer\)/, '只有会话页才自动续上次会话');
});

test('抽屉底部：版本号在左当检查更新入口，设置齿轮在右', () => {
  const html = read('app/index.html');
  const css = read('app/src/style.css');
  const js = read('app/src/main.js');
  const foot = html.slice(html.indexOf('<div class="drawer-foot">'), html.indexOf('</aside>'));
  const verAt = foot.indexOf('id="footVer"');
  const setAt = foot.indexOf('id="drawerSettings"');
  assert.ok(verAt > 0, '抽屉底部要有版本号');
  assert.ok(setAt > verAt, '设置齿轮排在版本号右边');
  assert.match(css, /\.drawer-foot-left\s*\{[^}]*margin-right:\s*auto/, '左边一组成组、图标成组靠右');
  assert.match(css, /\.drawer-foot-ver\s*\{[^}]*font:[^;]*mono/, '版本号用等宽字体，数字不抖');
  assert.match(js, /const foot = \$\('#footVer'\)/, '版本号要接上点击');
  // 点版本号当场给结论（检查中… → 已是最新 / 暂无安装包），不再只往设置页写一行看不见的提示。
  assert.match(js, /foot\.onclick = async \(ev\) => \{/, '点版本号就是查更新');
  // 结论写在版本号旁边（#footVerNote），版本号本身不动：改成结论再换回来像闪一下。
  assert.match(js, /showVerNote\('检查中…'\)/, '查询期间要有进行中的反馈');
  assert.match(js, /已是最新版本/, '查完要告诉用户结果');
  assert.match(html, /id="footVerNote"/, '结论要有自己的位置（在版本号旁边）');
  assert.match(css, /\.drawer-foot-note\s*\{[^}]*var\(--clay-deep\)/, '结论用主题色');
});

test('启动路径上用到的辅助函数必须是模块级，不能缩在别的函数里', () => {
  // 回归：platformClass 曾被写进 renderDrawer() 里，而 buildCard() 在启动时的
  // render() 里就要用它 → ReferenceError 把整个初始化打断，页面停在空态、点哪都没反应。
  assert.match(main, /^function platformClass\(platform\)/m, 'platformClass 必须在模块顶层定义');
  assert.doesNotMatch(main, /^ {2}function platformClass\(/m, '不能嵌在 renderDrawer 里');
});

test('点版本号：手动检查会清掉「稍后提醒」并当场弹更新窗口', () => {
  // 「点版本号不会跳更新」的成因：之前点过「稍后提醒」会记住该版本，
  // 之后手动点只写一行字不弹窗。手动点 = 现在就要结果，必须先清掉记忆。
  assert.match(main, /dismissed\.clear\(\)/, '手动检查前清掉「稍后提醒」');
  assert.match(main, /await checkUpdate\(true\)/, '版本号点击要按手动检查走');
  assert.doesNotMatch(main, /foot\.onclick[\s\S]{0,400}checkUpdate\(false\)/, '版本号点击不能再用静默检查');
});

test('远程页点别的电脑的会话：走壳切换，不自己导航', () => {
  const js = read('app/src/main.js');
  // 远程页把「去哪台、看哪条」交给本地页，由壳 connect（验 PIN、必要时换线）再打开。
  assert.match(js, /bootParams\.get\('pocket_server'\)/, '本地页要收下发来的机器');
  assert.match(js, /bootParams\.get\('pocket_session'\)/, '本地页要收下发来的会话');
  assert.match(js, /const target = servers\.find\(\(s\) => s\.id === bootServer\)/, '按 id 找回那台电脑');
  assert.match(js, /await connect\(target\)/, '先让壳连上（会验 PIN、会换线）');
  assert.match(js, /invoke\('open_session', \{ id: target\.id, sessionId: bootSession \}\)/, '再打开那条会话');
  assert.match(js, /history\.replaceState\(null, '', location\.pathname\)/, '参数用完要从地址栏抹掉');
  assert.match(js, /!bootServer/, '带着机器参数时不要同时自动续上次的会话');
});
