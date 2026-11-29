import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { nativeSource } from '../helpers/native-source.js';

/**
 * 原生壳两条栏的结构守卫。
 *
 * 判据来自 docs/方案/2026-11-16-原生壳两条栏.md：顶栏 44dp + 安全区减 10dp，
 * 底栏 40dp + 安全区，中间胶囊绝对居中。这些都是「照着 0.3.85 截图复刻」的数值，
 * 改错不会报错、只会让真机上差几个 dp，所以钉在这里。
 *
 * 只查结构与数值，不查 Kotlin 语法（那由 gradle 负责）。
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const native = join(root, 'app', 'src-tauri', 'android', 'native');

function read(name) {
  const path = join(native, name);
  assert.ok(existsSync(path), `${name} 必须存在：底栏与图标是原生壳的一部分，删了就退回网页壳`);
  return readFileSync(path, 'utf8');
}

/** 取一个函数的函数体（按大括号配平），用于局部断言而不误伤同名引用。 */
function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数：' + signature);
  const open = source.indexOf('{', start + signature.length);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error('函数没有闭合：' + signature);
}

function libRs() {
  return readFileSync(join(root, 'app', 'src-tauri', 'src', 'lib.rs'), 'utf8');
}

function bridgeRs() {
  return readFileSync(join(root, 'app', 'src-tauri', 'src', 'native_bridge.rs'), 'utf8');
}

test('顶栏高度是 44dp，安全区要减掉 10dp 再进 padding', () => {
  const bar = read('TopBarView.kt');
  assert.match(bar, /BAR_DP\s*=\s*44f/, '顶栏基准高度应为 44dp（0.3.85 的 calc(44px + max(0, safeTop-10px))）');
  assert.match(
    bar,
    /coerceAtLeast\(\s*0\s*\)/,
    '安全区要按 max(0, top - 10dp) 收缩：直接吃满状态栏会让顶栏比参照高一整条',
  );
  assert.match(bar, /dp\(10f\)/, '减掉的量是 10dp');
});

test('顶栏不再画平台图标，字形仍留在抽屉供机器行使用', () => {
  const bar = read('TopBarView.kt');
  assert.doesNotMatch(bar, /Glyphs\.Platform/, '顶栏不画平台图标，标题优先');
  const glyphs = read('Glyphs.kt');
  assert.match(glyphs, /mac/, '字形库要区分苹果');
  assert.match(glyphs, /win/, '字形库要区分 Windows');
  assert.match(glyphs, /setKind/, '平台字形要能在 mac / win / linux 之间切换形态');
  assert.match(glyphs, /strokePaint/, 'linux / unknown 是描边方框，不是填充');
});

test('顶栏只显示当前正在用的那条线路的延时', () => {
  const bar = read('TopBarView.kt');
  // 两行并排时，人得自己判断「现在走的是哪条」，而且标题被挤窄。
  // 线路状态里已经有选中的 channel（lan / wan / offline），直接按它显示一行。
  assert.equal(
    (bar.match(/addView\(laneRow/g) ?? []).length,
    1,
    '顶栏只留一行线路读数，不要再并排两行',
  );
  assert.doesNotMatch(bar, /wanRow\s*=\s*LaneRow/, '内/公不再各建一行');
  assert.match(bar, /"lan" -> "内网"/, '按选中的 channel 判断当前线路，名字用全称');
  assert.match(bar, /"relay", "wan" -> "中转"/, '中转叫「中转」，旧线上名 wan 也认');
  assert.match(bar, /"tailcat" -> "Tailcat"/, '第三条线叫「Tailcat」');
  assert.match(bar, /—/, '没通时值位写 —（与参照一致），不能写「不通」');
  // 换网中：读数还是上一张网的，写「切换中」而不是继续显示旧数字。
  assert.match(bar, /switching -> "切换中"/, '换网中要写「切换中」');
  assert.match(bar, /LaneRow/, '线路读数仍是一个独立单元，不能拼成一行字符串');
});

test('顶栏标题用正文色，不被装饰抢视线', () => {
  const bar = read('TopBarView.kt');
  assert.match(bar, /Theme\.text\(activity,\s*14\.5f,\s*p\.ink,\s*Theme\.Face\.SERIF_BOLD\)/,
    '标题保持衬线加粗正文色');
  assert.doesNotMatch(bar, /Glyphs\.Platform/, '顶栏没有平台图标抢标题');
});

test('底栏高度 40dp 并让出底部安全区', () => {
  const foot = read('FootBarView.kt');
  assert.match(foot, /BAR_DP\s*=\s*40f/, '底栏基准高度应为 40dp');
  assert.match(foot, /navigationBars|insets|applyInsets/, '底部安全区要进高度或 padding，否则手势条会压住按钮');
});

test('底栏左组两颗键：抽屉与侧栏，中间胶囊绝对居中', () => {
  const foot = read('FootBarView.kt');
  assert.match(foot, /Glyphs\.Menu/, '抽屉键是三条等长横线');
  assert.match(foot, /Glyphs\.Panel/, '侧栏键是方框加一条竖线');
  assert.match(foot, /gravity = Gravity\.CENTER/, '计数胶囊绝对居中：左右两组用 weight 会把它挤出中轴');
  assert.match(foot, /任务/, '任务计数文案');
  assert.match(foot, /子代理/, '子代理计数文案');
});

test('底栏工具键是 38dp 热区，计数读的是插件本地端点', () => {
  const foot = read('FootBarView.kt');
  assert.match(foot, /HIT_DP\s*=\s*38f/, '工具键 38×38dp：手指按得准，和参照一致');
  const ls = libRs();
  assert.match(ls, /LIVE_PATH/, 'Rust 侧要有 live 端点常量，否则壳拿不到任务计数');
  assert.match(ls, /fn fetch_live_counts/, '要有取计数的函数');
  assert.match(bridgeRs(), /shell\.live/, '桥要暴露 shell.live 给 Kotlin');
});

test('壳每 3 秒拉一次计数，卸载时停表', () => {
  const shell = nativeSource();
  assert.match(shell, /LIVE_POLL_MS\s*=\s*3\d{3}L/, '轮询间隔按秒级，别用毫秒级空转');
  assert.match(shell, /fun refreshLive\(/, '要有 refreshLive');
  assert.match(shell, /removeCallbacks/, 'unmount 必须撤掉轮询，否则界面销毁后还在发请求');
});

test('抽屉的会话状态点是空心 / 进行中实心，当前那条要高亮', () => {
  const drawer = read('DrawerView.kt');
  assert.match(drawer, /currentSessionId|currentSession/, '抽屉要知道当前会话是谁，否则高亮不到');
  const currentRow = /if \(isCurrent\) setBackgroundDrawable\(Theme\.rounded\(p\.inset\)\)/g;
  assert.equal((drawer.match(currentRow) ?? []).length, 2,
    '进行中与下面列表两处都用 p.inset 衬当前会话，不许只亮一处');
});

test('原生壳总开关打开：否则以上全部是死代码', () => {
  const patch = readFileSync(join(root, 'tools', 'patch-android-gradle.mjs'), 'utf8');
  assert.match(
    patch,
    /NATIVE_CHROME_ENABLED\s*=\s*true/,
    'NATIVE_CHROME_ENABLED 必须是 true：它 false 时 installNativeShell 直接 return，改多少 dp 都不会上真机',
  );
});

test('底栏上沿把 1dp 分隔线换成整宽分格进度条', () => {
  const foot = read('FootBarView.kt');
  const bar = read('SegmentBar.kt');
  // 需求：底栏上沿做成格子进度表。没有任务清单时仍要有一条 1dp 线把底栏分开。
  assert.ok(foot.includes('private val progress: SegmentBar'), '底栏要持有上沿进度条');
  assert.ok(foot.includes('private const val PROGRESS_DP = 3f'), '条高 3dp：比 1dp 线厚，又不占底栏高度');
  assert.ok(
    foot.includes('FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(PROGRESS_DP), Gravity.TOP)'),
    '进度条贴底栏上沿、铺满整宽',
  );
  assert.ok(
    foot.includes('progress.visibility = VISIBLE') && foot.includes('divider.visibility = GONE'),
    '有清单时进度条顶掉分隔线，两条线叠着会看成一条粗边',
  );
  assert.ok(
    foot.includes('progress.visibility = GONE') && foot.includes('divider.visibility = VISIBLE'),
    '没有清单时要退回那条 1dp 分隔线',
  );
  assert.ok(bar.includes('class SegmentBar(context: Context) : View(context)'), '两处共用一个画法');
});

test('总结条两侧可点：左侧摊开原生浮窗，右侧打开积分抽屉', () => {
  const chat = read('NativeChatView.kt');
  const shell = nativeSource();
  // 底栏已移除，入口搬到输入栏上方的总结条：左列整块开浮窗，右列整块开抽屉。
  const leftColumn = /val leftColumn = LinearLayout\(activity\)\.apply \{[\s\S]*?\n        \}/.exec(chat)?.[0] ?? '';
  assert.match(leftColumn, /setOnClickListener \{ toggleSummaryLivePanel\(\) \}/,
    '左列整块（标题、计数与它们之间的空白）都要能开浮窗');
  assert.match(leftColumn, /isClickable = true/, '空白处也要能点');
  assert.doesNotMatch(chat, /summaryGoal\.setOnClickListener|summaryCounts\.setOnClickListener/,
    '逐段监听已撤，统一由左列容器接管');
  const rightColumn = /val rightColumn = LinearLayout\(activity\)\.apply \{[\s\S]*?\n        \}/.exec(chat)?.[0] ?? '';
  assert.match(rightColumn, /setOnClickListener \{ openSummaryRightDrawer\(\) \}/,
    '右侧整列（工作区 + git）都要能点开抽屉，数据为空时也点得到');
  assert.doesNotMatch(chat, /summaryWorkspace\.setOnClickListener|summaryGit\.setOnClickListener/,
    '两个文本不再各自挂监听，统一由右列容器接管');
  const liveClick = bodyOf(chat, 'private fun toggleSummaryLivePanel(');
  assert.match(liveClick, /summaryStrip\.visibility != View\.VISIBLE/, '空态不点开上一会话的浮窗');
  assert.match(liveClick, /shell\.toggleLivePanel\(\)/, '浮窗开关仍走壳的入口');
  const rightClick = bodyOf(chat, 'private fun openSummaryRightDrawer(');
  assert.match(rightClick, /summaryStrip\.visibility != View\.VISIBLE/, '空态不点开上一会话的抽屉');
  assert.match(rightClick, /shell\.openRightDrawer\(\)/, '右侧抽屉走壳的新入口');
  assert.ok(shell.includes('override fun toggleLivePanel()'), '壳要有一个开合入口');
  assert.ok(shell.includes('override fun closeLivePanel()'), '遮罩与返回键都要能收它');
  assert.ok(shell.includes('override fun isLivePanelOpen()'), '开合是状态，返回键与轮询都要问');
  assert.ok(shell.includes('override fun openRightDrawer()'), '壳要有右侧抽屉入口');
  assert.ok(
    !shell.includes('window.__pocketToggleTodos'),
    '浮窗是原生画的：四段都来自 /__dsh-pocket/live，不该再转页面里那颗插件面板',
  );
});

test('浮窗跟系统日夜切换：调色板现读，切换后重铺底色与四张卡', () => {
  const live = read('LivePanelView.kt');
  // 需求：manifest 把 uiMode 写进了 configChanges，日夜切换不重建 Activity。
  // 调色板一旦缓存成 val，浮窗会永远停在切换前那套色上，深色模式里露出一块浅底。
  assert.ok(
    /private val p: Theme\.Palette get\(\) = Theme\.palette\(activity\)/.test(live),
    '调色板要现读，不能缓存',
  );
  assert.ok(live.includes('override fun onConfigurationChanged('), '日夜切换要接配置变更');
  const onCfg = live.slice(live.indexOf('override fun onConfigurationChanged('), live.indexOf('/** 摊开：'));
  assert.match(onCfg, /container\.paint\(\)/, '底色与抓手的重铺收在公共外壳的 paint()');
});

test('起手先问原生哪块板开着：壳会绕开页面直接开关面板', () => {
  const patch = readFileSync(join(root, 'tools', 'patch-android-gradle.mjs'), 'utf8');
  const facade = libRs();
  // 底栏 ☰、左缘接管条、返回键、以及原生侧的互斥都由壳直接开关面板，页面那份
  // isOpen / rOpen 只在它自己开关时才变。两份一岔开就是「两块板同时露出来」，
  // 或者「页面以为某块开着、滑动被当成往回收，滑中间毫无反应」。
  assert.ok(
    patch.includes('fun panelState(): String'),
    'PocketUI 要能把两侧开合借给页面查',
  );
  assert.ok(
    facade.includes('function syncPanelState()'),
    '起手时要有一个向原生对齐状态的入口',
  );
  assert.ok(
    facade.includes('ui.panelState()'),
    '对齐只能问壳要，不能靠自己那份布尔推',
  );
  assert.ok(
    facade.includes("typeof ui.panelState !== 'function'"),
    '没有桥（桌面端、网页版）时保持页面自己那份，别把开关锁死',
  );
});

test('页面回报当前会话：壳不再只认「点开过的那条」', () => {
  const shell = nativeSource();
  const patch = readFileSync(join(root, 'tools', 'patch-android-gradle.mjs'), 'utf8');
  const facade = libRs();
  // 现象：直连或切机器进来的页面，底栏进度要等去抽屉里点一下那条会话才有数。
  assert.ok(shell.includes('fun notePageSession(sessionId: String)'), '壳要接收页面报上来的会话 id');
  assert.ok(
    patch.includes('fun noteSession(id: String)') && patch.includes('.notePageSession(id)'),
    'PocketUI 要有 noteSession 桥，事件线程转到 UI 线程',
  );
  assert.ok(
    facade.includes('ui.noteSession(sid)'),
    '注入立面认出当前会话后要报一次，且相同 id 不重复喊',
  );
  assert.ok(
    facade.includes('var liveSidSent = ') ,
    '只报变化：每 4 秒一次的 tick 不该每次都过一趟 JS→Java',
  );
});

test('横向手势由壳先接：判定横向后，页面再也收不到跟手 move', () => {
  const patch = readFileSync(join(root, 'tools', 'patch-android-gradle.mjs'), 'utf8');
  const shell = nativeSource();
  const facade = libRs();
  // 页面在 WebView 里拿 clientX 量位移，而拖动期正文自己也在平移（applyShift），
  // 手指走 1 份只读到半份：表现就是发涩、半路停住、松手回弹。别的 App 丝滑是因为
  // 它们在 Activity 这一层就用屏幕坐标接管，页面根本不参与。
  assert.ok(
    patch.includes('override fun dispatchTouchEvent(ev: MotionEvent): Boolean'),
    '接管点必须在 Activity：这是唯一在页面之前看到触摸的地方',
  );
  assert.ok(
    patch.includes('MotionEvent.ACTION_CANCEL'),
    '接管时要把页面已经起手的那一段收掉，否则它跟着一起滚',
  );
  assert.ok(
    patch.includes('fun lockSwipe(locked: Boolean)'),
    '手指落在横向可滚元素里时，页面要能告诉壳这次别接管',
  );
  assert.ok(
    facade.includes('ui.lockSwipe('),
    '注入立面要在 touchstart 那一刻同步报，不能等移动了再报',
  );
  assert.ok(
    shell.includes('fun panelSideFor(dx: Float): Int'),
    '出哪块板由壳按露出量与方向定，页面不参与',
  );
  assert.ok(
    shell.includes('fun dragPanelRightBy(dx: Float)'),
    '右面板跟手要把手指位移换算成可见宽度，换算归壳',
  );
  assert.ok(
    shell.includes('fun touchesPanel(x: Float, y: Float): Boolean'),
    '手指落在面板自己身上时不能接管，否则面板里滚不动',
  );
});

test('有原生桥时页面不挂手势：两套监听是「打架」的根', () => {
  const facade = libRs();
  assert.ok(
    facade.includes('var NATIVE_PANELS = '),
    '要先问清楚有没有原生接管，再决定装不装页面那套',
  );
  assert.ok(
    facade.includes('if (!NATIVE_PANELS)'),
    '手机上有壳时页面只保留锁横滑上报，不再自己算面板位移',
  );
  assert.ok(
    facade.includes('rOpen ? rw : 0') && facade.includes('rbase - dx'),
    '网页版那条路径的方向也要修正：手指左移面板才进来',
  );
});

test('锁横滑是一次性的：一手结束就复位，不能把后面的滑动一起锁死', () => {
  const patch = readFileSync(join(root, 'tools', 'patch-android-gradle.mjs'), 'utf8');
  // 现象：滑一阵之后整屏不再响应，左右多滑几次又自己好了。锁横滑是个只由页面
  // 上报来复位的布尔，一旦某次落点是横向可滚元素，后面那些落在原生栏上的起手
  // 就没人来复位它——整屏一直当成「这次别接管」。
  const resets = (patch.match(/swipeLocked = false/g) || []).length;
  assert.ok(resets >= 2, '起手与结束各复位一次，才不会有跨手势的残留');
  assert.ok(
    patch.includes('swipeLocked = false') && patch.indexOf('swipeLocked = false') < patch.indexOf('swipeInPanel = s.touchesPanel'),
    '起手那一次要在把事件交给 WebView 之前复位：页面在 super 里才上报这一手',
  );
});

test('起手自愈：按面板真实位移对齐开合与露出量', () => {
  const shell = nativeSource();
  const patch = readFileSync(join(root, 'tools', 'patch-android-gradle.mjs'), 'utf8');
  // 现象同上一条的另一半：动画被打断、或某个分支没落定，布尔与画面对不上，
  // 于是「明明没开却当成开着」——往那个方向滑什么也不动。起手按 translationX
  // 把两边对齐一次，任何残留都在下一次起手自愈。
  assert.ok(shell.includes('fun syncPanelVisibility()'), '壳要有一个按真实位移对齐的入口');
  assert.ok(shell.includes('d.translationX + width'), '抽屉露出量 = 位移 + 宽度');
  assert.ok(shell.includes('width - r.translationX'), '右面板露出量 = 宽度 - 位移');
  assert.ok(patch.includes('syncPanelVisibility()'), '起手要调它，否则残留在下一次也不会自愈');
});

test('落在已拉开的面板里，仍能把它推回去', () => {
  const patch = readFileSync(join(root, 'tools', 'patch-android-gradle.mjs'), 'utf8');
  const shell = nativeSource();
  // 现象：0.3.109 之后从面板内部往回滑没有任何反应——起手落在板上就整手交回给
  // 面板（为了让它能滚），关闭方向也被一起挡掉了。
  assert.ok(
    patch.includes('s.panelPushesBack(side, dx)'),
    '面板内的起手要按方向放行，不能整手锁死',
  );
  assert.ok(
    shell.includes('fun panelPushesBack(side: Int, dx: Float): Boolean'),
    '放行规则写在壳里，与 panelSideFor 同一处',
  );
  assert.ok(
    shell.includes('if (side < 0) return drawerOpen && dx < 0f'),
    '左板往左推才是关闭',
  );
  assert.ok(
    shell.includes('if (side > 0) return rightOpen && dx > 0f'),
    '右板往右推才是关闭',
  );
});

test('Windows 图标要单独缩一点，四块方块铺满整格比苹果显大', () => {
  const glyphs = read('Glyphs.kt');
  // Windows 那条 path 是 0..24 满格，苹果只有 x 4.9..19.1、y 0..21.6；
  // 同样按「等比铺满边长」画，Windows 四条边全贴格，看起来比苹果大一圈。
  const scale = glyphs.match(/WIN_SCALE\s*=\s*([\d.]+)f/);
  assert.ok(scale, 'Windows 需要一份自己的缩放常量');
  const k = Number(scale[1]);
  assert.ok(k > 0.7 && k < 1, `Windows 缩放要略小于 1 又别太小，当前 ${k}`);
  assert.match(glyphs, /draw\(winPath, canvas, WIN_SCALE/, '画 Windows 时用这份缩放');
});

test('Windows 图标要往下挪一点，缩完以后重心比标题高', () => {
  const glyphs = read('Glyphs.kt');
  // 真机量过：苹果那条 path 细长（宽 14.2 / 高 21.6），Windows 是满格四块。
  // 同样缩到 <1 之后，Windows 的方块整体比中文标题的光学中线高约 1.4dp，
  // 看上去像浮在字上面。按格高的固定比例往下推，不按 dp 写死，
  // 这样图标尺寸再调时偏移会跟着变。
  const dy = glyphs.match(/WIN_DY\s*=\s*([\d.]+)f/);
  assert.ok(dy, 'Windows 需要一份垂直补偿');
  const k = Number(dy[1]);
  assert.ok(k > 0 && k < 0.2, `补偿量按格高的比例给，别超过 0.2，当前 ${k}`);
  assert.match(glyphs, /WIN_SCALE,\s*WIN_DY/, '画 Windows 时把补偿一起传进去');
});

test('底栏抽屉键旁边是进行中会话数，只有数字', () => {
  const foot = read('FootBarView.kt');
  assert.match(foot, /private val activeCount: TextView/, '要有专门的计数单元');
  assert.match(foot, /renderActive\(/, '计数由壳推过来，不在底栏自己算');
  assert.match(foot, /activeCount\.text = /, '写的是纯数字');
  assert.doesNotMatch(foot, /activeCount\.text = .*进行中/, '只要数字，不再带「进行中」这种文案');
  // 数字必须紧挨抽屉键，不能飘到胶囊那边。
  const drawerAt = foot.indexOf('Glyphs.Menu');
  const countAt = foot.indexOf('// 进行中的会话数');
  assert.ok(drawerAt > -1 && countAt > drawerAt, '计数要加在抽屉键之后');
  const sidebarAt = foot.indexOf('Glyphs.Panel(activity, p.muted, right = false');
  assert.ok(sidebarAt > countAt, '计数要排在侧栏键之前，才算「抽屉键旁边」');
  // 真机看着「放得随意」：sizeGears 会把这一组每个孩子都撑成 38dp 方格子，
  // 数字跟着撑就成一个空格子、字贴左上角。数字不是键，不能被它按格子撑。
  assert.match(foot, /if \(child !is Gear\) continue/, 'sizeGears 只撑键，别把进行中数字也拉成方格子');
  assert.match(foot, /gravity = Gravity\.CENTER\b/, '数字自己居中，别靠格子撑');
});

test('抽屉沿用同一份进行中清单，底栏不再收计数', () => {
  const shell = nativeSource();
  assert.match(shell, /fun activeSessions\(\)/, '判定要有单一出处，两处各写一套必然漂移');
  const drawer = read('DrawerView.kt');
  assert.match(drawer, /shell\.activeSessions\(\)/, '抽屉那一列要用这份清单');
  assert.doesNotMatch(drawer, /wasEngaged\(s\.id\)/, '抽屉里不该再自己算一遍');
  assert.doesNotMatch(shell, /footBar\?\.renderActive\(/, '底栏已移除，不再推进行中计数');
});

test('目标受阻原因为 JSON null 时不画「等：null」', () => {
  // 回归：宿主 blockedReason 发 JSON null，Kotlin optString 读出字符串 "null"，
  // isNotEmpty() 为真，浮窗目标卡 meta 拼出「等：null」。归一化后该字段为空串。
  const panel = read('LivePanelView.kt');
  assert.match(
    panel,
    /blockedReason\s*=\s*str\(goalValue,\s*"blockedReason"\)/,
    'blockedReason 必须走把 JSON null 归一成空串的读取函数，不能直接用 optString',
  );
  assert.match(
    panel,
    /if \(v == "null"\s*\|\|.*v == "NULL"\)/,
    '归一化函数要把字面量 "null" 判成空串',
  );
});

test('浮窗只画有内容的那几段，全空时只留一句', () => {
  const panel = read('LivePanelView.kt');
  // 空段整块不出现：四张空卡叠着，等于让人逐个确认「这里也没有」。
  assert.match(panel, /if \(snapshot\.todoTotal > 0\) addCard\(tasksCard\(snapshot\)\)/, '任务段有清单才建卡');
  assert.match(panel, /if \(snapshot\.goal != null\) addCard\(goalCard\(snapshot\)\)/, '有目标才建目标卡');
  assert.match(panel, /if \(snapshot\.agentTotal > 0\) addCard\(teamCard\(snapshot\)\)/, '有子代理才建团队卡');
  assert.match(
    panel,
    /if \(snapshot\.team\.enabled && snapshot\.team\.total > 0\) addCard\(teamTasksCard\(snapshot\)\)/,
    '团队任务开了且有条目才建共享任务卡',
  );
  assert.match(panel, /if \(cards\.childCount == 0\) addCard\(blankCard\(\)\)/, '四段全空也要有一句话，不留空底');
});

test('重挂原生壳后重问一次顶栏安全区：切日夜不能把顶栏顶进状态栏', () => {
  const shell = nativeSource();
  // 构造期请求发生在挂进窗口之前，系统不回派；切日夜拆层重建后顶栏就压住时钟。
  const barAt = shell.indexOf('topBar = bar');
  const reqAt = shell.indexOf('ViewCompat.requestApplyInsets(bar)');
  assert.ok(barAt > -1 && reqAt > barAt, '挂上顶栏之后要再问一次 insets');
  assert.doesNotMatch(shell, /ViewCompat\.requestApplyInsets\(foot\)/, '底栏已移除，不再重问');
});

test('切日夜重挂原生壳后向页面补问一次会话 id：页面自己不会重报', () => {
  // 重挂后胶囊不出数、标题回落成机器名。从旧壳取 id 交不出来——旧壳本来就没有：
  // 会话是靠页面回报的，而页面里 liveSidSent 去重，sid 没变就不再喊一次。
  // 唯一拿得到的是页面自己，所以壳挂好后要主动问一次。
  const shell = nativeSource();
  const facade = libRs();
  assert.ok(
    facade.includes('window.__pocketSessionNow = function ()'),
    '注入立面要留一个「现在看的是哪条会话」的查询口',
  );
  const at = shell.indexOf('override fun attachWebView(');
  assert.ok(at > -1, '挂载入口要能找到');
  const block = shell.slice(at, at + 1600);
  assert.ok(block.includes('__pocketSessionNow'), '壳挂好 WebView 后要问一次页面，页面不会自己重报');
  assert.match(
    block,
    /notePageSession\(sid\)/,
    '问到 id 就补回当前会话，否则底栏胶囊与顶栏标题一直回落成机器名',
  );
});

test('目标靶心挂在目标会话的进行中行统计区，不悬在进行中区顶部', () => {
  // 目标属于具体会话：靶心必须跟着那条会话行走。旧版把它当区顶的独立 View，
  // 真机上看着像一枚悬空图标，用户认不出它属于谁。
  const glyphs = read('Glyphs.kt');
  assert.match(glyphs, /class Target\s*\(/, 'Glyphs 要有自绘的 Target 靶心图标，不用字符或位图');
  assert.match(glyphs, /drawCircle/, '靶心由同心圆画成');
  const bar = read('FootBarView.kt');
  assert.match(bar, /Glyphs\.Target/, '底栏胶囊旁要挂 Target 图标');

  const drawer = read('DrawerView.kt');
  const row = bodyOf(drawer, 'private fun activeRow(');
  assert.match(row, /Glyphs\.Target/, '靶心画在进行中会话行里');
  assert.match(row, /goalActive\s*&&\s*session\.id\s*==\s*goalSessionId/, '只有目标所属的那条会话行才画靶心');
  assert.doesNotMatch(drawer, /goalGlyph/, '进行中区顶部不能再挂独立靶心 View');
  const active = bodyOf(drawer, 'private fun renderActive(');
  assert.doesNotMatch(active, /goalGlyph/, '进行中区不再单独控制靶心显隐');
  const renderGoal = bodyOf(drawer, 'fun renderGoal(');
  assert.match(renderGoal, /goalSessionId\s*=\s*sessionId/, '抽屉要记住目标属于哪条会话');

  const shell = nativeSource();
  assert.match(shell, /drawer\?\.renderGoal\(goalActive,\s*sessionId,\s*goalRounds\)/, '壳把目标所属会话 id 与轮次推给抽屉');
});

test('目标靶心旁显示 n/max 轮次，抽屉收到同一份文案', () => {
  // 轮次是「这条目标还要跟多久」的唯一数字；图标读同一份文案，不能各画一套。
  const shell = nativeSource();
  assert.match(shell, /maxRounds > 0/, '只有配了轮次上限才算有轮次');
  assert.match(shell, /roundsStarted\}\/\$\{goal\.maxRounds\}/, '轮次取已开始轮数与上限');
  assert.match(shell, /val goalRounds =/, '壳折出一份轮次文案');
  assert.doesNotMatch(shell, /renderGoal\(goalActive, goalRounds\)/, '底栏已移除，不再收轮次文案');
  assert.match(shell, /renderGoal\(goalActive, sessionId, goalRounds\)/, '抽屉收到同一份轮次文案');

  const foot = read('FootBarView.kt');
  assert.match(foot, /fun renderGoal\(active: Boolean, rounds: String = ""\)/, '底栏 renderGoal 带轮次参数');
  const footGoal = bodyOf(foot, 'fun renderGoal(');
  assert.match(footGoal, /goalRoundsLabel\.text = rounds/, '底栏把文案写进靶心旁的标签');
  assert.match(footGoal, /goalRoundsLabel\.visibility = if \(active && rounds\.isNotEmpty\(\)\)/, '无轮次或目标不活动时收起标签');
  const colors = bodyOf(foot, 'private fun applyCapsuleColors()');
  assert.match(colors, /goalRoundsLabel\.setTextColor/, '胶囊换色时轮次标签跟着换');

  const drawer = read('DrawerView.kt');
  assert.match(drawer, /fun renderGoal\(active: Boolean, sessionId: String, rounds: String = ""\)/, '抽屉 renderGoal 带轮次参数');
  const drawerGoal = bodyOf(drawer, 'fun renderGoal(');
  assert.match(drawerGoal, /goalRounds = rounds/, '抽屉记住轮次文案');
  const render = bodyOf(drawer, 'fun render(snapshot: SessionSnapshot)');
  assert.match(render, /goalRounds/, '轮次变化要触发进行中区重画');
  const row = bodyOf(drawer, 'private fun activeRow(');
  assert.match(row, /goalRounds\.isNotEmpty\(\)/, '只有有轮次才在靶心旁加数字');
  assert.match(row, /goalRoundsLabel/, '轮次文字挂在靶心旁');
});

test('目标与团队卡点展开收起都会强制重画并重算浮窗高度', () => {
  // 回归：bind() 对同一 snapshot 有去重守卫，点卡片只翻状态却把同一份快照再传进去，
  // 命中守卫直接 return，视图没重建，看起来就是「点了没反应」。
  const panel = read('LivePanelView.kt');
  assert.match(
    panel,
    /private fun refreshCards\(snapshot: LiveSnapshot\)/,
    '要有专门的重建方法，不能只在点击里翻状态变量',
  );
  const refresh = panel.slice(panel.indexOf('private fun refreshCards'));
  assert.match(refresh, /bound = null/, '重建前要清 bound，否则同快照会被去重守卫挡掉');
  assert.match(refresh, /bind\(snapshot\)/, '清完要重新 bind 当前快照');
  assert.match(refresh, /measureSheet\(/, '重建后要重新量浮窗高度');
  assert.match(
    panel,
    /goalExpanded = !goalExpanded; refreshCards\(snapshot\)/,
    '目标正文点击要走强制重建，不是裸 bind',
  );
  assert.match(
    panel,
    /teamShowAll = !teamShowAll; refreshCards\(snapshot\)/,
    '团队卡点击要走强制重建，不是裸 bind',
  );
});

test('目标正文行距收紧到 1.2 倍', () => {
  const panel = read('LivePanelView.kt');
  assert.match(panel, /setLineSpacing\(0f,\s*1\.2f\)/, '1.6 倍行距太松，正文贴在一起才读得快');
  assert.doesNotMatch(panel, /setLineSpacing\(0f,\s*1\.6f\)/, '旧的 1.6 倍行距不能残留');
});

test('目标图标箭头从右上扎进靶心，不是朝右上飞离', () => {
  // 参考图是箭尖落靶心、菱形羽在右上。旧画法把 Γ 形箭头放在右上，方向正好反了。
  const glyphs = read('Glyphs.kt');
  const target = glyphs.slice(glyphs.indexOf('class Target'), glyphs.indexOf('class Pulse'));
  assert.match(target, /18\.6f \* s, 5f \* s/, '箭杆要连到右上角的箭羽端');
  assert.match(target, /16\.4f \* s, 5f \* s/, '右上端要画菱形箭羽');
  assert.match(target, /11f \* s, 12\.4f \* s/, '箭头尖要落在靶心附近');
  assert.doesNotMatch(target, /20\.5f \* s, 3\.5f \* s/, '旧的朝右上飞离画法不能残留');
});

// ---- Timeline 接入三界面：数据解析 + 三处展示的接线守卫 ----

test('浮窗快照解析 timeline：带空串归一与 P0 字段，不把 JSON null 画成字', () => {
  const panel = read('LivePanelView.kt');
  assert.match(panel, /data class LiveTimeline\(/, '浮窗要有时间线快照类型');
  assert.match(panel, /val timeline = root\.optJSONObject\("timeline"\)/, '要从 /live 的 timeline 键解析');
  assert.match(panel, /str\(timeline, "activeTreeTitle"\)/, '树标题走把 JSON null 归一成空串的函数');
  assert.match(panel, /priority = str\(item, "priority"\)/, '叶子优先级按字符串读，null 归一成空串');
  assert.match(panel, /val timeline: LiveTimeline = LiveTimeline\(\)/, 'LiveSnapshot 要带 timeline 默认值');
});

test('浮窗目标在前、时间线在后，报告是卡内页签且默认任务', () => {
  const panel = read('LivePanelView.kt');
  const goalAt = panel.indexOf('if (snapshot.goal != null) addCard(goalCard(snapshot))');
  const hostAt = panel.indexOf('timelineHost = host');
  assert.ok(goalAt > -1 && hostAt > goalAt, '目标卡要先加，时间线卡贴在它下面');
  assert.match(panel, /if \(snapshot\.timeline\.total > 0 \|\| snapshot\.timeline\.reports\.isNotEmpty\(\)\)/, '有任务或报告才建时间线卡位');
  assert.match(panel, /private var timelineSection = 0/, '三档默认任务是 0');
  assert.match(panel, /headExtra = timelineSwitcher\(\)/, '时间线卡标题行带任务/报告/树切换');
  assert.match(panel, /host\.addView\(when \(section\) \{/, '三档共用一个卡位');
  assert.match(panel, /private fun timelineCard\(snapshot: LiveSnapshot\): View/, '任务页签的绘制入口仍在');
  assert.doesNotMatch(panel, /addCard\(reportCard\(snapshot\)\)/, '报告不能单独占一张卡');
});

test('底栏胶囊 renderLive 带 timeline 可选参数，时间线与任务文案二选一', () => {
  const bar = read('FootBarView.kt');
  assert.match(bar, /fun renderLive\(todo: LiveCount\?, agent: LiveCount\?, timeline: LiveCount\? = null, timelineTitle: String = ""\)/, '胶囊签名带可选 timeline 与标题');
  assert.match(bar, /"时间线 \$\{/, 'timeline 来源写「时间线」文案');
  assert.match(bar, /"任务 \$\{/, 'todos 来源保留「任务」文案');
});

test('底栏两行胶囊压进 40dp：两行都 11sp、行距 1.0、上下 padding 3dp', () => {
  // 回归：80d9ecb 给胶囊加了一行时间线标题，字号/行距/内边距都沿用单行时代的数值，
  // 两行总高超出 40dp 底栏，gravity=CENTER 把多出的部分推到屏幕外，真机上底缘被裁。
  const foot = read('FootBarView.kt');
  assert.match(foot, /timelineTitleLabel = Theme\.text\(activity, 11f/, '两行统一 11sp');
  // Theme.text 默认行距 1.15，必须在标题上显式覆盖成 1.0，否则只改字号仍会溢出。
  assert.match(foot, /timelineTitleLabel = Theme\.text\(activity, 11f[\s\S]{0,160}?setLineSpacing\(0f, 1f\)/, '标题行距要显式压到 1.0');
  assert.match(foot, /setPadding\(dp\(10f\), dp\(3f\), dp\(10f\), dp\(3f\)\)/, '胶囊上下内边距压到 3dp');
  assert.match(foot, /BAR_DP\s*=\s*40f/, '底栏仍是 40dp，不靠加高掩盖溢出');
});

test('底栏胶囊第一行标题永不折行：宽屏先用满，真放不下才省略', () => {
  const foot = read('FootBarView.kt');
  const label = foot.slice(
    foot.indexOf('timelineTitleLabel = Theme.text('),
    foot.indexOf('goalGlyph = Glyphs.Target'),
  );
  assert.match(label, /maxLines = 1/, '第一行压成单行，不换行');
  assert.match(label, /ellipsize = TextUtils\.TruncateAt\.END/, '真放不下时末尾省略');
  assert.match(foot, /import android\.text\.TextUtils/, '省略号常量要有 import');
  assert.doesNotMatch(foot, /timelineTitleLabel\.maxWidth = dp\(CAPSULE_MAX_TITLE_DP/,
    '不再写死 200dp：底栏还有富余就先用满');
  assert.match(foot, /applyTitleMaxWidth\(\)/, '标题限宽有统一收口');
  assert.match(foot, /displayMetrics\.widthPixels/, '限宽按屏幕实宽算');
  const chrome = foot.slice(foot.indexOf('private fun applyChromeVisibility()'), foot.indexOf('胶囊可见性的唯一收口'));
  assert.match(chrome, /applyTitleMaxWidth\(\)/, '两端工具键收起后要放宽标题');
});

test('壳把 timeline 计数折进快照，底栏不再收胶囊', () => {
  const shell = nativeSource();
  assert.match(shell, /val timeline = if \(snapshot\.timeline\.enabled\)/, '壳要从快照折出 timeline 计数');
  assert.match(shell, /liveSnapshot = snapshot/, '同一份快照留给浮窗按当前会话重画');
  assert.doesNotMatch(shell, /footBar\?\.renderLive\(/, '底栏已移除，不再推胶囊计数');
  const footer = read('FootBarView.kt');
  assert.match(footer, /fun renderLive\(todo: LiveCount\?, agent: LiveCount\?, timeline: LiveCount\? = null, timelineTitle: String = ""\)/, '胶囊签名带标题，作为第一行');
  assert.match(footer, /timelineTitleLabel\.visibility = if \(title\.isEmpty\(\)\) GONE else VISIBLE/, '无标题收起第一行，退回单行胶囊');
});

test('抽屉 TaskProgress 带 source 字段，进行中区统一画 n/m 不加线字', () => {
  const models = read('Models.kt');
  assert.match(models, /data class TaskProgress\(/, 'TaskProgress 仍在 Models 里');
  assert.match(models, /val source: String = ""/, 'TaskProgress 保留来源字段');
  const drawer = read('DrawerView.kt');
  assert.match(drawer, /\$\{it\.source\}/, '来源进了列表签名：timeline → todo 切换要重画');
  assert.match(drawer, /Glyphs\.TaskList\(context, tone, COUNT_ICON_DP\)/, '进行中区用任务图标区分计数来源');
  assert.match(drawer, /text = "\$\{tasks\.completed\}\/\$\{tasks\.total\}"/, '两种来源都画 n/m');
  assert.doesNotMatch(drawer, /"线\$\{/, '不再在线数前加「线」字');
});

// ---- 按实际位置与百分比画分段条 ----

test('SegmentBar 支持逐格状态 + 每格百分比填充，不再靠「前 N 格」', () => {
  const bar = read('SegmentBar.kt');
  assert.match(bar, /data class BarSegment\(/, '要有段位类型：一格一条任务');
  assert.match(bar, /fun setSegments\(segments: List<BarSegment>\)/, '要有设置段位的方法');
  assert.match(bar, /seg\.progress/, '每格按自己的百分比填充');
  assert.match(bar, /seg\.state/, '每格按自己的状态选颜色');
});

test('0% 整格填色，明确读数才按比例填', () => {
  const bar = read('SegmentBar.kt');
  assert.match(bar, /private fun fillOf\(seg: BarSegment\): Float/, '填充量要归一');
  assert.match(bar, /if \(base <= 0f\) return 1f/, '零值整格填色');
  assert.doesNotMatch(bar, /MIN_ACTIVE_FILL/, '不再有 16% 保底');
  assert.equal((bar.match(/val fill = fillOf\(seg\)/g) || []).length, 2, '分格与连续条两处画法都走同一口径');
});

test('底栏与抽屉都把段位推给同一个 SegmentBar', () => {
  const foot = read('FootBarView.kt');
  const drawer = read('DrawerView.kt');
  assert.match(foot, /progress\.setSegments\(/, '底栏上沿按段位画');
  assert.match(drawer, /setSegments\(/, '抽屉进行中行按段位画');
  const models = read('Models.kt');
  assert.match(models, /val segments: List<BarSegment> = emptyList\(\)/, 'TaskProgress 要带段位');
});

test('浮窗时间线行显示 note 与 details，报告有独立页签', () => {
  const panel = read('LivePanelView.kt');
  assert.match(panel, /val details: String = ""/, '明细要带详情字段');
  assert.match(panel, /item\.details\.isNotEmpty\(\)/, '有详情就在行下画出来');
  assert.match(panel, /private fun reportCard\(/, '报告要有单独的卡');
  assert.match(panel, /snapshot\.timeline\.reports\.isNotEmpty\(\)/, '有报告才建卡');
  assert.match(panel, /data class LiveReport\(/, '报告快照类型');
});

// ---- 多组任务树：浮窗列出全部并切换查看 ----

test('浮窗快照带树列表，树切换状态存在视图外', () => {
  const panel = read('LivePanelView.kt');
  assert.match(panel, /data class LiveTree\(/, '要有树摘要类型');
  assert.match(panel, /val trees: List<LiveTree> = emptyList\(\)/, 'LiveTimeline 要带树列表');
  assert.match(panel, /var timelineSelectedTree: String = ""/, '当前查看哪棵树存在视图外，扛住 3 秒重建');
  assert.match(panel, /optJSONArray\("trees"\)/, '从 /live 的 timeline.trees 解析');
});

test('浮窗任务/报告之外加第三档「树」，点选只重绘时间线卡', () => {
  const panel = read('LivePanelView.kt');
  assert.match(panel, /tab\("树 \$\{/, '第三个页签是树列表，带组数');
  assert.match(panel, /private fun treeListCard\(/, '树列表要有专门的卡');
  assert.match(panel, /private var timelineSection = 0/, '页签状态是三档（任务/报告/树），默认任务');
});

test('三档页签文案带数量，卡头不再重复计数', () => {
  const panel = read('LivePanelView.kt');
  assert.match(panel, /tab\("任务 \$\{/, '任务档带 完成/总数');
  assert.match(panel, /tab\("报告 \$\{/, '报告档带份数');
  assert.match(panel, /tab\("树 \$\{/, '树档带组数');
  const card = bodyOf(panel, 'private fun timelineCard(snapshot: LiveSnapshot): View');
  assert.doesNotMatch(card, /份报告/, '卡头不再重复报告数，数量在页签里');
});

test('选中树后任务卡画那棵树的数据，再点同一棵回到活动树', () => {
  const panel = read('LivePanelView.kt');
  assert.match(panel, /private fun viewedTimeline\(/, '要有「当前查看哪棵树」的统一取数');
  const card = bodyOf(panel, 'private fun timelineCard(snapshot: LiveSnapshot): View');
  assert.match(card, /viewedTimeline\(snapshot\)/, '任务卡按选中的树取数，不是永远读活动树');
  const switcher = bodyOf(panel, 'private fun treeListCard(snapshot: LiveSnapshot): View');
  assert.match(switcher, /timelineSelectedTree = if \(timelineSelectedTree == tree\.activeTreeId\) "" else tree\.activeTreeId/,
    '再点已选中的树要清掉选择，回到活动树');
});

test('页签文字在胶囊内上下居中，不再靠下', () => {
  // 回归：真机截图里三档文字贴着胶囊下沿，上方空出一截；
  // 根因是盒子 1dp + 文字 2dp 只加在上边，下边都是 0。
  const panel = read('LivePanelView.kt');
  const switcher = bodyOf(panel, 'private fun timelineSwitcher(): View');
  assert.match(switcher, /setPadding\(dp\(2f\), dp\(1f\), dp\(2f\), dp\(1f\)\)/, '盒子上下各留 1dp');
  assert.match(switcher, /setPadding\(dp\(5f\), 0, dp\(5f\), 0\)/, '页签文字不再单侧加 2dp 上内边距');
  assert.match(switcher, /setLineSpacing\(0f, 1f\)/, '页签行距压到 1.0：1.15 的额外行距会把字面顶离中心');
});

// ---- 既有守卫 ----

test('浮窗仍独立挂载，抽出动画保留底栏背后起点', () => {
  // 底栏已移除，不再有层级遮住浮窗；抽出起点仍用 Origin.FOOT 的既有位移。
  const shell = nativeSource();
  const atLive = shell.indexOf('val live = LivePanelView');
  assert.ok(atLive > -1, '浮窗仍挂在壳里');
  assert.doesNotMatch(shell, /val foot = FootBarView/, '底栏不再挂载');
  const live = read('LivePanelView.kt');
  const container = read('SheetContainer.kt');
  assert.match(
    container,
    /Origin\.FOOT -> \(sheetHeight \+ Theme\.dp\(activity, 16f\)\)\.toFloat\(\)/,
    '起点位移仍是「卡片高度 + 两段间距」，把整块压到底栏顶边之下',
  );
  assert.match(live, /container\.playOpen\(SheetContainer\.Origin\.FOOT, animate\)/, '开动画走底栏背后位移');
  assert.match(container, /fun playClose\(/, '收动画由公共外壳按同一位移回落');
});


test('团队卡一行一个成员，右侧按万显示消耗 token', () => {
  // 两列格子会把每个成员的名字截成两行、时长又占一行；时间线已经改成一行一条，
  // 团队卡照它的版式画，名字与 token 读数在同一行扫得完。
  const panel = read('LivePanelView.kt');
  const team = panel.slice(panel.indexOf('private fun teamCard'), panel.indexOf('private fun teamTasksCard'));
  assert.doesNotMatch(team, /for \(column in 0\.\.1\)/, '两列格子不能残留');
  assert.match(team, /for \(member in shown\).*agentRow\(member\)/, '一个成员一行');
  assert.ok(team.indexOf('agentRow') > team.indexOf('val shown'), '成员行要在筛选之后逐条画');

  const row = panel.slice(panel.indexOf('private fun agentRow'), panel.indexOf('private fun teamTasksCard'));
  assert.match(row, /dot\(if \(member\.running\)/, '行首状态点照时间线的画法：在跑与完成一眼分开');
  assert.match(row, /side\(tokenText, hot = member\.running\)/, '右侧的 token 读数复用侧栏文字样式');
  // 时长与 token 是两件独立的事：时长答「跑了多久」，token 答「烧了多少」。
  // 都压在同一行；在跑/收工由行首状态点区分，文字不重复说「已运行/已结束」。
  assert.match(row, /side\(elapsed\(member\.activeMs\), hot = member\.running\)/, '时长必须用活跃时长，不能用 createdAt');
  assert.doesNotMatch(row, /已运行|已结束/, '状态词不再重复占宽度');

  // token 数按万显示：除以 1e4、一位小数；读不到就不画这一格，不能写 0。
  assert.match(panel, /private fun formatWan\(tokens: Long\?\): String/, '要有独立的万格式化函数');
  const fmt = panel.slice(panel.indexOf('private fun formatWan'));
  assert.match(fmt, /10_?000/, '万 = token / 10000');
  assert.match(fmt, /Math\.round\(/, '保留一位小数要四舍五入');
  assert.match(fmt, /tokens == null\) return ""/, '没读数给空串，壳就不画');

  // JSON → 快照：缺 token 要给 null，不画 0。
  assert.match(panel, /member\.optLong\("tokens", -1L\)/, '从 JSON 读 token');
  assert.match(panel, /data class LiveAgent\([^)]*tokens: Long\?/, '快照成员带可选 token');
  assert.match(panel, /member\.optLong\(\"activeMs\", -1L\)/, '从 JSON 读活跃时长');
  assert.match(panel, /activeMs = if \(activeValue >= 0\) activeValue else null/, '读不到给 null');
  const elapsedFn = panel.slice(panel.indexOf('private fun elapsed('), panel.indexOf('private fun withAlpha('));
  assert.match(elapsedFn, /activeMs == null.*时长未知/, '缺时长显示未知，不回退到创建时刻');
});
