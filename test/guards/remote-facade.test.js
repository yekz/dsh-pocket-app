// 结构守卫：远程会话页的 App 立面（顶部标题行 + 推送式工作区抽屉 + 整页手势）。
// 这一层是注入到 DSH 页面里的，没有组件树可依赖，所以只能钉住源码里的骨架。
// 拆掉的症状：手机上看着一切正常，只是顶栏没了、抽屉点不开、会话列表永远是空的。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Rust 源码里内联 HTML 是转义过的字符串；先还原引号，断言才好读。
const rust = readFileSync(new URL('../../app/src-tauri/src/lib.rs', import.meta.url), 'utf8').replace(/\\"/g, '"');

const cssBlock = (name) => {
  const hit = new RegExp(`const ${name}: &str = r#"([\\s\\S]*?)"#;`).exec(rust);
  assert.ok(hit, `lib.rs 里找不到 ${name}`);
  return hit[1];
};

test('顶栏固定、不透明、给刘海留出安全区，且不用 backdrop-filter', () => {
  const css = cssBlock('REMOTE_FACADE_CSS');
  assert.match(css, /#__pocket_top\s*\{[^}]*position:\s*fixed/, '顶栏必须固定，不能跟着会话内容滚走');
  assert.match(css, /#__pocket_top\s*\{[^}]*env\(safe-area-inset-top/, '顶栏要给刘海/状态栏留出高度');
  assert.match(css, /#__pocket_top\s*\{[^}]*background:\s*var\(--bar-solid\)/, '顶栏必须用不透明底色（半透明毛玻璃会让下面的字透上来）');
  assert.doesNotMatch(css, /backdrop-filter/, 'App 立面不要毛玻璃：老 WebView 上又卡又糊');
});

test('底栏只剩工具键：抽屉在最左、侧栏其次，没有机器胶囊和设置齿轮', () => {
  assert.match(rust, /id="__pocket_drawer_btn"/, '抽屉键要作为现有底栏的一颗 .gear 注入');
  assert.match(rust, /id="__pocket_drawer_btn"[^>]*aria-label="工作区"/, '无文字图标必须有 aria-label="工作区"');
  assert.match(rust, /M4 6h16M4 12h16M4 18h16/, '抽屉图标是三条等长横线（标准 menu）');
  assert.match(rust, /id="__pocket_drawer_btn"[\s\S]{0,300}id="__pocket_menu"/, '抽屉键排在最左边，侧栏键在它之后');
  assert.doesNotMatch(rust, /class="pp"/, '机器胶囊（.pp）已从底栏移除，换机器只走抽屉');
  assert.doesNotMatch(cssBlock('BAR_CSS'), /\.pp\b/, '机器胶囊的样式不能留死代码');
});

test('抽屉是推送式：宽 min(80vw,320px)、200ms、正文与顶底栏一起平移', () => {
  const css = cssBlock('REMOTE_FACADE_CSS');
  assert.match(css, /--pd-w:\s*min\(80vw,\s*320px\)/, '抽屉宽度只定义一次，正文位移量复用同一个变量');
  assert.match(css, /#__pocket_drawer\s*\{[^}]*transform:\s*translateX\(-100%\)/, '关闭态整体推出屏幕');
  assert.match(css, /transition:\s*transform \.2s/, '开合动画 200ms');
  assert.match(css, /html\.pd-open body > \*\s*\{[^}]*translateX/, '打开时正文整体右移');
  assert.match(css, /html\.pd-open #__pocket_bar,html\.pd-open #__pocket_top\{[^}]*translateX/, 'fixed 的顶栏底栏要跟着一起平移');
  assert.match(css, /html\.pd-open #__pocket_bar,html\.pd-open #__pocket_top\{[^}]*width:calc\(100% - var\(--pd-w\)\)/, '平移同时收窄，否则右侧按钮被推出屏幕');
  assert.match(css, /z-index:\s*2147483647/, '抽屉要压过底栏与页面内容');
});

test('遮罩只负责「点一下就关」，不再压暗', () => {
  const css = cssBlock('REMOTE_FACADE_CSS');
  assert.match(css, /#__pocket_mask\s*\{[^}]*background:\s*none/, '推送式抽屉不叠暗色遮罩');
  assert.doesNotMatch(css, /rgba\(20,20,19/, '不能留暗色遮罩的旧值');
});

test('抽屉底部固定贴底：只有一颗齿轮，走 App 的跳转地址', () => {
  const js = cssBlock('REMOTE_FACADE_JS');
  const css = cssBlock('REMOTE_FACADE_CSS');
  assert.match(js, /data-pd="settings"/, '底部要有「设置」入口');
  assert.doesNotMatch(js, /data-pd="add"/, '添加电脑归设置页，抽屉里不重复');
  assert.match(js, /__APP_SETTINGS__/, '设置入口的地址由 Rust 填（远程页不知道 App 页在哪）');
  assert.doesNotMatch(js, /__APP_ADD__/, '抽屉不再有添加电脑的链接');
  // 图标是滑杆（三条横线 + 两个滑钮）：19px 下齿轮的齿糊成一团，实测被用户指出「畸形」。
  const settingsAnchor = js.slice(js.indexOf('data-pd="settings"'));
  assert.match(settingsAnchor.slice(0, 700), /<svg/, '设置画成图标，不写文字');
  assert.match(settingsAnchor.slice(0, 700), /<circle/, '滑杆要有滑钮，不是纯三条线');
  assert.match(css, /\.pd-foot\s*\{[^}]*border-top/, '入口区与列表之间有分隔线');
  assert.match(css, /\.pd-foot\s*\{[^}]*env\(safe-area-inset-bottom/, '入口区要躲开 iPhone 底部横条');
});

test('抽屉按电脑分组：每台的目录与会话挂在自己名下', () => {
  const js = cssBlock('REMOTE_FACADE_JS');
  const css = cssBlock('REMOTE_FACADE_CSS');
  assert.match(js, /__LINKS__/, '机器表由壳注入（远程页不知道别的机器地址）');
  assert.match(js, /__SESSIONS__/, '会话快照由壳注入（只有壳有所有电脑的视图）');
  assert.match(js, /byId\[snaps\[i\]\.id\] = snaps\[i\]/, '会话按机器 id 归组');
  assert.match(js, /'pd-g'/, '每台电脑一个分组');
  assert.match(css, /\.pd-g\s*\{[^}]*border-bottom/, '分组之间有细线');
  assert.match(css, /\.pd-g \.pd-ws\s*\{[^}]*padding-left/, '工作区缩进在机器名下');
  assert.match(rust, /dshpocket:\/\/switch\?id=/, '桌面端切机器走自定义协议，由壳拦下切视图');
});

test('会话行单行省略：标题可缩、模型标签不缩、标题与模型同一行', () => {
  const css = cssBlock('REMOTE_FACADE_CSS');
  assert.match(css, /\.pd-s \.t\s*\{[^}]*flex:\s*1 1 auto/, '标题占满剩余宽度');
  assert.match(css, /\.pd-s \.t\s*\{[^}]*min-width:\s*0/, 'min-width:0 是省略号生效的前提');
  assert.match(css, /\.pd-s \.t\s*\{[^}]*white-space:\s*nowrap/, '会话标题只允许一行');
  assert.match(css, /\.pd-s \.model\{[^}]*flex:0 0 auto/, '缩写模型标签不能被压扁');
  assert.match(css, /\.pd-s \.model\{[^}]*white-space:nowrap/, '模型标签只允许一行');
  assert.match(css, /\.pd-s \.body\{[^}]*flex-direction:row/, '标题与模型挤在同一行');
  assert.doesNotMatch(css, /\.pd-s \.m\{/, '时间列整列删：不再画相对时间');
});

test('整页左右滑：整屏都是起手区、捕获阶段监听、只在真横向时拦默认滚动', () => {
  const js = cssBlock('REMOTE_FACADE_JS');
  assert.match(js, /touchstart/, '用触摸事件（移动端 WebView 上 pointer 事件的 preventDefault 不可靠）');
  assert.match(js, /touchmove/, '滑动过程要能拦下纵向滚动');
  assert.match(js, /passive:\s*false/, '不声明 passive:false 就 preventDefault 不了');
  assert.match(js, /preventDefault\(\)/, '真横向时才拦，纵向要放行给页面滚动');
  assert.doesNotMatch(js, /START_RATIO/, '整屏都是起手区：不再按 clientX 判左右半屏');
  assert.match(js, /PANEL_SETTLE_RATIO = 1 \/ 3/, '松手阈值只有一份，取面板宽度的 1/3：超过就补完，否则回弹');
  assert.match(js, /function panelSettle\(side, dx\)/, '松手判定左右共用同一个函数，不按视口宽度算');
  assert.match(js, /function pickPanel\(dx\)/, '出哪块板只有一个判断入口');
  // 两条 touchstart：一条是网页版/桌面端的跟手（手机上整体不装），另一条只把
  // 「这一指落在横向可滚元素里」报给原生壳。真正算位移的只有前者，所以仍然是一套。
  assert.equal(js.match(/addEventListener\('touchstart'/g).length, 2, '整页只能有一套跟手 touchstart，外加一条锁横滑上报');
  assert.equal(js.match(/addEventListener\('touchmove'/g).length, 1, '整页只能有一套 touchmove');
  assert.match(js, /if \(!NATIVE_PANELS\) \{/, '手机上有原生接管时，页面这套整体不装：两套同时活着就是「打架」');
  assert.match(js, /inHorizontalScroller\(ev\.target\)/, '落在可横滚元素里不起手，那是页面自己的手势');
  assert.match(js, /EDGE_PX = 32/, '最边缘那条仍记录为 32px，供真机排查与原生豁免对齐');
  assert.doesNotMatch(js, /EDGE_PX = 24/, '不要退回 24px');
  assert.match(js, /capture:\s*true/, '监听要挂在捕获阶段，避免被页面自己的手势 stopPropagation 掉');
  assert.match(js, /Math\.abs\(dy\)\s*\*\s*1\.5/, '横向要明显大于纵向，避免斜着滚一下就把抽屉带出来');
  assert.match(js, /window\.__pocketDrawer/, '留一个真机可查的句柄（手势到底有没有进来）');
});

test('跟手位移按屏幕坐标量，不被正文推送带偏', () => {
  const js = cssBlock('REMOTE_FACADE_JS');
  assert.match(js, /var dx = t\.screenX - drag\.x/, '位移要用屏幕横坐标之差：正文跟着推开时客户端坐标会缩水，跟手只剩一半');
  assert.doesNotMatch(js, /t\.clientX - drag\.x/, '不再用 clientX 求位移');
  assert.match(js, /x: ev\.touches\[0\]\.screenX/, '起点也取屏幕坐标，两端同口径');
  assert.match(js, /y: ev\.touches\[0\]\.screenY/, '纵向同样按屏幕坐标，否则横纵比会算错');
});

test('起手先向原生对齐两侧开合状态', () => {
  const js = cssBlock('REMOTE_FACADE_JS');
  assert.match(js, /function syncPanelState\(\)/, '要有向原生对齐状态的入口');
  assert.match(js, /ui\.panelState\(\)/, '问壳要「左,右」两位状态');
  assert.match(js, /isOpen = st\.charAt\(0\) === '1'/, '第一位是左抽屉');
  assert.match(js, /rOpen = st\.charAt\(1\) === '1'/, '第二位是右面板');
});

test('一侧露出一点，另一侧就不接手势', () => {
  const js = cssBlock('REMOTE_FACADE_JS');
  assert.match(js, /var shownLeft = 0/, '要记左板当前露出多少像素');
  assert.match(js, /var shownRight = 0/, '要记右板当前露出多少像素');
  assert.match(js, /if \(shownLeft > 1\) return PANEL_LEFT/, '左板露出就只认左板');
  assert.match(js, /if \(shownRight > 1\) return PANEL_RIGHT/, '右板露出就只认右板');
});

test('抽屉开合上报原生，返回手势收抽屉而不是退页面（Android）', () => {
  const js = cssBlock('REMOTE_FACADE_JS');
  assert.match(js, /window\.PocketUI\.setDrawerOpen\(open\)/, '开合要同步给原生 Activity');
  assert.match(js, /catch \(e\) \{\}/, '桥只有 Android 有，其它平台必须被 try/catch 兜住');
  assert.match(js, /window\.__pocketCloseDrawer = closeDrawer;/, '原生返回手势调这个钩子');
});

test('抽屉数据走同源端点，失败要有兜底，点会话优先走桥接函数', () => {
  const js = cssBlock('REMOTE_FACADE_JS');
  assert.match(js, /fetch\('\/__dsh-pocket\/sessions'/, '会话数据从代理短路端点取，不能跨站');
  assert.match(js, /\.catch\(/, '拉不到会话时要给一句说明，不能留空白抽屉');
  assert.match(js, /__dshPocketOpenSession/, '点会话优先调用插件注入的打开函数');
  assert.match(js, /data-session-id/, '没有桥接函数时退到点页面上同 id 的会话行');
});

// 标题行要放「当前会话标题」，不是机器名：DSH 把会话标题写进 document.title。
test('顶栏标题跟着会话标题走，机器名退成头像提示', () => {
  assert.match(rust, /data-pd-title/, '标题位要有可被脚本改写的标记');
  assert.match(rust, /data-pd-fallback/, '拿不到会话标题时要有机器名兜底');
  assert.match(rust, /function syncTitle\(\)/, '标题要由脚本同步，而不是注入时写死');
  assert.match(rust, /new MutationObserver\(syncTitle\)/, '切会话会改 document.title，要盯住 <title>');
  assert.match(rust, /--pocket-top-h:calc\(44px/, '标题行高度按 44px 基准，安全区只补 env()');
});

test('远程页抽屉底部：版本号在左、齿轮在右，点版本号就地出结论', () => {
  const js = cssBlock('REMOTE_FACADE_JS');
  const css = cssBlock('REMOTE_FACADE_CSS');
  const verAt = js.indexOf('pd-foot-ver');
  const setAt = js.indexOf('data-pd="settings"');
  assert.ok(verAt > 0, '底部要有版本号');
  assert.ok(setAt > verAt, '齿轮排在版本号右边');
  assert.match(js, /__APP_VERSION__/, '版本号由壳填（远程页不知道 App 版本）');
  // 点版本号要当场给结论（用户 2026-11-14 明确要求）：没有更新时在版本号原地
  // 用主题色写「已是最新版本」，有更新时在当前页弹更新层——都不许跳走。
  assert.doesNotMatch(js, /pd-foot-ver[^>]*href=/, '远程页版本号不许带跳转链接');
  assert.match(js, /<button type="button" class="pd-foot-ver" data-pd="update"/, '版本号是可点的按钮');
  assert.match(js, /var UPDATE = __UPDATE_INFO__/, '更新清单由壳注入（清单服务器没有 CORS）');
  assert.match(js, /flashVer\('已是最新版本'\)/, '没有更新时就地写结论');
  assert.match(js, /function showUpdate\(info\)/, '有更新时在当前页弹更新层');
  assert.match(css, /\.pd-foot-ver\.ok\{color:var\(--bar-clay\)/, '结论用主题色');
  assert.match(css, /\.pd-foot-ver\s*\{[^}]*margin-right:\s*auto/, '版本号靠左、图标成组靠右');
});

test('手机立面：底栏无竖分割线、抽屉底栏与底栏同高、抽屉顶部不叠第二份安全区', () => {
  // 44px 高的横条上那道 1px 竖线只是噪音（用户 2026-11-14 明确要求去掉）。
  assert.match(rust, /#__pocket_bar \.pbr::before\{display:none\}/, '底栏右侧分割线要收掉');
  // 抽屉底栏与页面底栏同高，两处并排才是一条线：用固定高度而不是 padding 撑。
  assert.match(rust, /\.pd-foot\{[^}]*height:calc\(40px \+ env\(safe-area-inset-bottom,0px\)\)/, '抽屉底栏高度对齐底栏');
  // 抽屉本体已经留过顶部安全区，内容区再叠一份就是一大片空白。
  assert.match(rust, /\.pd-body\{[^}]*padding:0 0 12px\}/, '抽屉内容区不再留多余空白');
  assert.doesNotMatch(rust, /\.pd-body\{[^}]*env\(safe-area-inset-top/, '抽屉内容区不得再叠顶部安全区');
  // <button> 自带灰底与描边，底栏按钮要清干净，只留图形。
  assert.match(rust, /\.pd-foot-btn\{[^}]*-webkit-appearance:none/, '底栏按钮要清掉浏览器默认外观');
  assert.match(rust, /\.pd-foot-btn\{[^}]*border:0;background:none/, '底栏按钮无边框无底色');
});

test('宿主标题让位、当前会话高亮、离线机器不乱跳', () => {
  const js = cssBlock('REMOTE_FACADE_JS');
  const css = cssBlock('REMOTE_FACADE_CSS');
  // 我们已经有顶栏标题，宿主那一行标题重复；只留它的按钮，把横向空间还给按钮组。
  assert.match(css, /\[data-mobile-nav="frame"\] \[class\*="_titleCluster"\]\{display:none!important\}/, '宿主会话标题要隐藏');
  assert.match(css, /\[data-mobile-nav="frame"\] \[class\*="_titleRow"\]\{[^}]*justify-content:flex-end/, '标题行让给右侧按钮组');
  // 壳打开会话走 eval，地址栏没有 session=，只按查询串判断就永远高亮不到。
  assert.match(rust, /window\.__pocketCurrentSession = id/, '壳打开会话时要记下当前这条');
  // 取会话只有一处实现（底栏那段），抽屉只转发：两份实现会各错各的。
  assert.match(js, /function currentSessionId\(\) \{\s*return pocketCurrentSession\(\);/, '抽屉高亮要转发到唯一那处实现');
  assert.match(rust, /if \(window\.__pocketCurrentSession\) return String\(window\.__pocketCurrentSession\)/, '要认壳记的这条');
  assert.match(rust, /data-session-id\]\[aria-current="true"\]/, '也要认宿主标出的当前行');
  assert.match(js, /'pd-s' \+ \(s\.running \? ' running' : ''\) \+ \(m\.cur && s\.id === currentSessionId\(\) \? ' cur' : ''\)/, '当前会话要有选中态');
  // 手机端切机器必须走壳：远程页自己 location.href 过去，就绕过了壳的线路/PIN 判断，
  // 一条过期线路的 PIN 敲下去就是「要输密码」，跳到密码页后还回不来。
  assert.match(rust, /\{APP_PAGE\}\?pocket_view=session&pocket_server=\{\}/, '手机端 link 指向本地页的切换入口');
  assert.doesNotMatch(rust, /else if !used\.is_empty\(\) \{\s*entry_url\(s, used\)/, '不再直接把别的机器地址当链接');
  assert.match(js, /m\.href\.indexOf\('pocket_server='\) >= 0/, '会话 id 用壳认的参数名捎过去');
  assert.match(js, /var offline = !m\.href;/, '机器不可点时要能在样式上标出来');
});

// 远程页抽屉过去烘死在注入那一刻的 SNAPSHOT：改名/新建会话要过很久（甚至切机器整页重载）才出现。
// 壳用 eval 把全量快照补推到 window.__pocketSessions，setter 接住即刻重画——远程页没有 Tauri IPC，
// 这是最后一公里唯一的走法（复用 __pocketUpdate 的 eval 补推范式）。
test('壳补推会话快照：window.__pocketSessions 的 setter 接住就重画', () => {
  const js = cssBlock('REMOTE_FACADE_JS');
  assert.match(js, /Object\.defineProperty\(window, '__pocketSessions'/, '必须挂 setter，不能只是个静态变量');
  assert.match(js, /set: function \(next\)/, 'setter 接收壳 eval 进来的新快照');
  assert.match(js, /SNAPSHOT = next/, 'setter 要把新值写回抽屉用的那份快照');
  assert.match(js, /if \(isOpen\) render\(\)/, '抽屉开着就立刻重画，不等用户重新点开');
  assert.match(rust, /window\.__pocketSessions = /, '壳侧要用 eval 写进 window.__pocketSessions');
});

// 旧版 loadSessions 把壳 entry {id,online,workspaces} 整块换成插件原始快照（没有 id/online），
// 于是 byId[m.id] 落空 → render 判 !snap.online → 整台机器塌成「这台电脑现在连不上」。
test('点刷新只合并 workspaces，保留壳 entry 的 id/online，不再误报连不上', () => {
  const js = cssBlock('REMOTE_FACADE_JS');
  assert.match(js, /fetch\('\/__dsh-pocket\/sessions'/, '刷新仍取同源端点（当前这台）');
  assert.doesNotMatch(js, /servers\[i\] = data/, '不许整块替换壳 entry（会丢 id/online）');
  assert.match(js, /servers\[i\]\.workspaces = data\.workspaces/, '只把会话数据合并进当前那台');
  assert.match(js, /\.catch\(/, '拉不到会话时兜底，不留空白');
});

// 当前会话那条高亮只在「第一次拉开抽屉」时画过一次：之后切会话（点宿主侧栏、壳 eval 跳转）
// 都不重画，.cur 就冻结在首帧 —— 用户看到的是「高亮停在旧那一条」。
// render() 自己按签名幂等（pdSig 里已经含 currentSessionId），所以每次都走一遍几乎不花钱。
test('抽屉每次拉开都重算签名：当前会话高亮跟着切会话走', () => {
  const js = cssBlock('REMOTE_FACADE_JS');
  assert.doesNotMatch(js, /if \(!loadedAt\) \{ render\(\)/, '不许只在首次打开时画一次（高亮会冻结在首帧）');
  assert.doesNotMatch(js, /var loadedAt = 0;/, 'loadedAt 只服务「只画一次」的早退，随它一起删掉');
  assert.match(js, /function openDrawer\(\)[\s\S]{0,1200}render\(\);/, '每次拉开都走一次 render（签名没变就只是一次字符串比较）');
});

// 远程页点「下载并安装」没反应：Android WebView 既没有 DownloadListener 也没有多窗口，
// target=_blank 的直链什么都不会发生（真机上就是「点了没动静」）。
// 手机端改成导航回本地页，由 Rust 侧的 open_external 落地（ACTION_VIEW → 系统下载器）。
test('更新下载：点「立即更新」就地起下载，不再跳页再弹一个', () => {
  const js = cssBlock('REMOTE_FACADE_JS');
  // 真机路径曾经是「点按钮 → 跳 ?pocket_view=update → 又弹一个原生对话框」，
  // 用户看到两个样式与按钮顺序都不一样的框，等于同一件事问两遍。
  assert.match(js, /PocketUI\.update\(/, '手机端直接让壳起系统下载器');
  assert.doesNotMatch(js, /go\.href = APP_UPDATE/, '不许再把按钮做成跳本地页的链接');
  assert.match(js, /\^dshpocket:/, '桌面端仍然按自定义协议分流');
  const patch = readFileSync(new URL('../../tools/patch-android-gradle.mjs', import.meta.url), 'utf8');
  assert.match(patch, /fun update\(url: String\): Boolean/, 'PocketUI 桥要暴露 update(url)');
  assert.match(patch, /fun update\(url: String\): Boolean[\s\S]{0,200}openExternal\(url\)/, '桥里交给 openExternal（ACTION_VIEW → 系统下载器）');
});

test('更新弹窗两种形态：居中、标题与按钮顺序一致', () => {
  const css = cssBlock('REMOTE_FACADE_CSS');
  const js = cssBlock('REMOTE_FACADE_JS');
  assert.match(css, /\.pd-sheet\{[^}]*align-items:center/, '远程页这一框要居中，不能贴底');
  assert.match(css, /\.pd-sheet\{[^}]*justify-content:center/, '水平方向也居中');
  assert.match(js, /pd-sheet-title', '发现新版本'/, '标题与原生对话框同一句');
  assert.match(js, /'立即更新'/, '主按钮文案与原生对话框一致');
  const laterAt = js.indexOf("'稍后'");
  const goAt = js.indexOf("pd-sheet-go', '立即更新'");
  assert.ok(laterAt > -1 && goAt > laterAt, '按钮顺序与原生一致：先稍后，再立即更新');
});

test('点版本号：清单跟随重定向取回，取晚了也能就地出结论', () => {
  const js = cssBlock('REMOTE_FACADE_JS');
  // 清单地址在服务器上是一次 301；探测那套 agent 是 redirects(0)，用它取就永远取不到。
  assert.match(rust, /let agent = ureq::AgentBuilder::new\(\)\s*\n\s*\.timeout\(Duration::from_millis\(UPDATE_TIMEOUT_MS\)\)\s*\n\s*\.build\(\);/, '取清单要用跟随重定向的 agent');
  assert.match(rust, /fn push_update_info\(app: &AppHandle, shared: &Shared\)/, '取到清单要推给已开页面');
  assert.match(rust, /window\.__pocketUpdate = /, '推送写进页面');
  assert.match(js, /function updateInfo\(\) \{ return window\.__pocketUpdate \|\| UPDATE; \}/, '点击时优先读后推的那份');
  assert.match(js, /flashVer\('正在检查更新…'\)/, '还没取到清单时给「正在检查」而不是「没配服务器」');
});

test('右侧抽屉产物区：排在积分之上、可读 __pocketArtifacts、文件名可点击下载', () => {
  const js = cssBlock('REMOTE_FACADE_JS');
  const css = cssBlock('REMOTE_FACADE_CSS');
  // 产物区 DOM 必须在积分面板之前（用户要求「显示到积分面板上面」）。
  // B 版两块同级：resetBody 先挂 aBox 再挂 rCredits，积分内容进 rCreditsBody。
  const aAppend = js.indexOf('rBody.appendChild(aBox)');
  const creditsAppend = js.indexOf('rBody.appendChild(rCredits)');
  assert.ok(aAppend > 0 && creditsAppend > 0, '产物章节与积分章节都要追加到抽屉正文');
  assert.ok(aAppend < creditsAppend, '产物章节 DOM 必须排在积分章节之前');
  assert.match(css, /#__pocket_artifacts\s*\{/, '产物区要有自己的样式（不复用积分面板）');
  // 数据来自壳 eval 的 window.__pocketArtifacts，不自己拉接口。
  assert.match(js, /window\.__pocketArtifacts/, '产物数据只读壳补推的那份');
  assert.match(js, /Object\.defineProperty\(window, '__pocketArtifacts'/, '要挂 setter，壳 eval 进来就重画');
  assert.match(js, /function renderArtifacts\(\)/, '要有独立的产物渲染入口');
  // 下载 URL：路径常量由壳注入（不在 JS 里硬编码第二份），带 token 与 path。
  assert.match(js, /__FILE_DOWNLOAD_PATH__/, '下载端点路径由壳注入，立面不硬编码');
  assert.match(rust, /const FILE_DOWNLOAD_PATH: &str = "\/__dsh-pocket\/file";/, 'Rust 侧要有下载路径常量供立面注入');
  assert.match(js, /__dsh-pocket\/file|FILE_DOWNLOAD/, '下载 URL 要指向下载端点');
  assert.match(js, /download/, '链接带 download 属性/走下载语义');
  assert.match(js, /token=/, '下载 URL 要带 token（与页面同源鉴权一致）');
  assert.match(js, /encodeURIComponent/, 'path 与 name 要 URL 编码');
  assert.match(js, /暂无产物/, '空态文案要有');
  // 文案与链接都走 textContent / setAttribute，不拼 HTML（文件名来自 DSH 宿主）。
  assert.match(js, /textContent/, '产物文字走 textContent，不能按 HTML 拼');
});

test('右抽屉 B 版双章节：产物与积分同级、各自标题行带时间/计数，无顶栏无关闭按钮', () => {
  const js = cssBlock('REMOTE_FACADE_JS');
  const css = cssBlock('REMOTE_FACADE_CSS');
  // 用户要求「积分是积分，产物是产物，上下两块同级标题」，并去掉整个顶栏与 ×。
  // 旧顶栏节点与关闭按钮必须消失；关闭只靠遮罩 / 宿主 toggle / 拖拽。
  assert.doesNotMatch(js, /var rHead = text\('div', 'pr-head'\)/, '旧的「积分」顶栏节点要删掉');
  assert.doesNotMatch(js, /var rCloseBtn = text\('button', 'pr-x'/, '旧的 × 关闭按钮要删掉');
  assert.doesNotMatch(css, /\.pr-head\s*\{/, '顶栏样式要删掉');
  assert.doesNotMatch(css, /\.pr-x\s*\{/, '关闭按钮样式要删掉');
  // B 版：每章一道陶土短线 + 标题行（标题 / 时间 / 计数）。
  assert.match(css, /\.pr-dash\s*\{[^}]*background:\s*var\(--bar-clay\)/, '每章要有陶土短线作签名');
  assert.match(css, /\.pr-srow\s*\{[^}]*display:\s*flex/, '标题行要是 flex');
  assert.match(css, /\.pr-time\s*\{[^}]*font-variant-numeric:\s*tabular-nums/, '时间要用等宽字形');
  assert.match(css, /\.pr-sec\s*\+\s*\.pr-sec\s*\{[^}]*border-top:\s*1px solid var\(--bar-line\)/, '两块之间要有淡线分隔');
  // 两块都挂上标题行：产物「会话产物」+ 积分「积分」，各带时间。
  // 两块共用 pr-dash / pr-srow / pr-time / pr-cnt 一套结构类，只是容器不同。
  assert.match(js, /aDash/, '产物区要有陶土短线节点');
  assert.match(js, /aTime\.textContent = \(data && data\.at\) \? clockTime\(data\.at\)/, '产物标题行显示产物自己的更新时间');
  assert.match(js, /rCreditsTime/, '积分标题行要显示积分自己的更新时间');
  assert.match(js, /aCount\.textContent/, '产物标题行显示产物项数');
  assert.match(js, /rCreditsCount\.textContent/, '积分标题行显示渠道数');
  assert.match(js, /'会话产物'/, '产物模块标题保留');
  assert.match(js, /'积分'/, '积分模块标题保留');
});

test('底栏任务计数可点：点一下展开/收起页面里的任务清单', () => {
  const css = cssBlock('BAR_CSS');
  const js = cssBlock('INJECT_JS');
  // 需求：进度就摆在眼前，点一下数字就能展开，不必先开抽屉再滑回对话。
  assert.match(
    css,
    /#__pocket_bar \.pbc\{[^}]*pointer-events:auto/,
    '胶囊要接点击：底栏本体是 pointer-events:none，子元素必须自己打开',
  );
  assert.doesNotMatch(
    css,
    /#__pocket_bar \.pbc\{[^}]*pointer-events:none/,
    '再写回 none 就点不动了',
  );
  assert.match(js, /window\.__pocketToggleTodos/, '要留一个可被原生壳调用的钩子');
  assert.match(
    js,
    /\[data-testid="todo-panel"\] button/,
    '只认宿主的 data-testid：CSS module 的哈希类名每次升级都会变',
  );
  assert.match(js, /liveBox\.addEventListener\('click'/, '网页壳里点胶囊走同一套展开/收起');
});
