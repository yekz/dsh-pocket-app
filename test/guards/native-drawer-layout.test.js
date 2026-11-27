import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const NATIVE_DIR = 'app/src-tauri/android/native';

test('系统日夜切换时原生壳会重挂，不会停在旧主题', () => {
  const script = read('tools/patch-android-gradle.mjs');
  // AndroidManifest 的 configChanges 带着 uiMode，Activity 不重建：
  // 不在 onConfigurationChanged 里处理，抽屉会一直是切换前的配色。
  assert.ok(script.includes('onConfigurationChanged'), 'MainActivity 模板要覆写 onConfigurationChanged');
  assert.ok(
    script.includes('Configuration.UI_MODE_NIGHT_MASK'),
    '要按 uiMode 判断日夜，而不是读一次就缓存住',
  );
  assert.ok(script.includes('shell?.unmount()'), '换主题要拆掉旧壳，否则旧调色板一直在');
  assert.ok(
    script.includes('installNativeShell(web)'),
    '拆掉之后必须重挂，否则抽屉直接消失',
  );
});

test('抽屉左轨只有一条竖线：机器名、工作区、状态点都落在 34dp', () => {
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  // 机器头：12 内边距 + 15 图标 + 7=> 名字落在 34。
  assert.ok(drawer.includes('setPadding(dp(12f), 0, dp(14f), 0)'), '机器头内边距要 12 起手');
  assert.ok(drawer.includes('dp(15f), dp(15f)).apply { rightMargin = dp(7f) }'), '机器名要落在 34dp');
  // 工作区抬头与会话状态点同一条线，会话标题再右一档（34 + 12 + 8 = 54）。
  assert.ok(drawer.includes('setPadding(dp(34f), 0, dp(14f), 0)'), '工作区与会话行共用 34dp 左轨');
  assert.ok(
    drawer.includes('LinearLayout.LayoutParams(dp(12f), dp(12f)).apply { rightMargin = dp(8f) }'),
    '状态点 12dp + 8dp 间距，标题才落在 54dp',
  );
  // 进行中行：平台图标吃最左留白，状态点照样 12 + 10 = 34。
  assert.ok(
    drawer.includes('setPadding(dp(12f), 0, dp(14f), 0)'),
    '进行中行要让平台图标进最左留白',
  );
  assert.ok(
    drawer.includes('dp(12f), dp(12f)).apply { rightMargin = dp(10f) }'),
    '进行中行的状态点也要落在 34dp',
  );
});

test('行高由常量定死，内容撑不动行', () => {
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  for (const name of ['HEAD_DP', 'WS_ROW_DP', 'ROW_DP', 'ACTIVE_DP']) {
    assert.ok(drawer.includes(`const val ${name}`), `抽屉要有 ${name}，行高不能靠内容撑`);
  }
  assert.ok(
    drawer.includes('match().apply { height = dp(ROW_DP) }'),
    '会话行要显式给 height：带 emoji 的行不能比别的行高',
  );
  assert.ok(
    !drawer.includes('sessionRow(server.id, session, p), wrap()'),
    '会话行宽度必须撑满：wrap 宽度下标题的 weight 拿不到剩余空间，模型贴不到右缘',
  );
});

test('进行中区不截断，松紧给在容器上', () => {
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  assert.ok(!drawer.includes('ACTIVE_MAX'), '不按条数截断：有几件列几件');
  assert.ok(
    !drawer.includes('条待处理'),
    '不再显示「还有 N 条待处理」：条目全部列出来',
  );
  assert.ok(drawer.includes('const val ACTIVE_DP = 28f'), '进行中行高与列表一致 28dp');
  assert.ok(
    drawer.includes('dp(ACTIVE_GAP_DP), 0, dp(ACTIVE_GAP_DP)'),
    '上下留白给在 activeBox 的 padding 上，不靠加行高',
  );
  assert.equal(
    (drawer.match(/\.addView\(separator\(p\.clay\)/g) ?? []).length,
    2,
    '进行中区只上下各一条 1dp 主题色线：不加整圈框，也不铺底色',
  );
  assert.ok(!drawer.includes('ACTIVE_RADIUS_DP'), '不再用圆角外框');
  assert.ok(!drawer.includes('ACTIVE_INSET_DP'), '外框不内缩，与列表同宽');
});

test('模型名去掉版本 v 与连接符，右缘整块对齐', () => {
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  assert.ok(drawer.includes('private fun tidyModel'), '模型名要有统一改写函数');
  assert.ok(
    drawer.includes('raw.replace("-", "")'),
    '连接符与词间空格一起去掉：v4.1-flash 读作 4.1flash',
  );
  assert.ok(
    drawer.includes('Regex("flash", RegexOption.IGNORE_CASE)') && drawer.includes('replace(text, "f")'),
    'flash 缩成一个 f：4.1flash 读作 4.1f',
  );
  assert.ok(
    drawer.includes("text[0] == 'v' || text[0] == 'V'") && drawer.includes('text[1].isDigit()'),
    '只削 v 紧跟数字的那一个，别把 vibe 削成 ibe',
  );
  // 图标和名字当作一整块贴右：名字不能再吃 weight，否则中间留出弹性空洞。
  assert.ok(!drawer.includes('MODEL_COL_DP'), '模型列不再定宽，96dp 的固定列会撕出空洞');
  assert.ok(
    drawer.includes('row.addView(name, wrap())'),
    '名字要 wrap 宽度贴图标，别再 rank 满整列',
  );
});

test('抽屉脚注线与底栏上沿齐平：脚注栏 39dp 加 1dp 线等于底栏 40dp', () => {
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  const footBar = read(`${NATIVE_DIR}/FootBarView.kt`);
  const footDp = drawer.match(/const val FOOT_DP = ([\d.]+)f/)?.[1];
  const barDp = footBar.match(/const val BAR_DP = ([\d.]+)f/)?.[1];
  assert.ok(footDp && barDp, '两边底栏高度都要由常量定死');
  assert.equal(barDp, '40', '底栏总高 40dp，那 1dp 分隔线画在栏内');
  assert.equal(footDp, '39', '抽屉脚注栏 39dp，加上面那条 1dp 线才与底栏齐平');
  // 线是 root 的独立子 View、排在脚注栏之前；否则 1dp 会算进 39dp 里，线又低回去。
  assert.ok(
    drawer.indexOf('root.addView(footLine,') > -1 &&
      drawer.indexOf('root.addView(footLine,') < drawer.indexOf('root.addView(foot,'),
    '分隔线要紧贴在脚注栏上面，两行都在 root 里',
  );
});

test('当前会话标题用 clayText，clay 本色对比度不够', () => {
  const theme = read(`${NATIVE_DIR}/Theme.kt`);
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  assert.ok(theme.includes('val clayText: Int,'), '调色板要有 clayText 一档');
  assert.ok(drawer.includes('p.clayText'), '当前会话标题要用 clayText');
});

test('进行中行有任务清单时摞一条分格进度条，行高多出那一层', () => {
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  const bar = read(`${NATIVE_DIR}/SegmentBar.kt`);
  const theme = read(`${NATIVE_DIR}/Theme.kt`);
  // 格数就是任务总数：7 件任务画 7 格，完成的填绿、进行中的填主题色。
  assert.ok(bar.includes('const val MAX_SEGMENTS = 14'), '超过 14 格退回连续条，再细分就糊成虚线');
  assert.ok(
    theme.includes('val done: Int,') && theme.includes('done = 0xFF1A7F37.toInt(),') && theme.includes('done = 0xFF7EE787.toInt(),'),
    '完成绿在调色板定义两次：浅色 #1A7F37、深色 #7EE787，两套都过 AA',
  );
  assert.ok(!bar.includes('DONE_COLOR'), 'SegmentBar 不再自建颜色常量，统一走调色板');
  assert.ok(
    bar.includes('i < completed -> doneColor') && bar.includes('i < completed + inProgress -> nowColor'),
    '前 completed 格填完成色，接着 inProgress 格填主题色，其余留轨',
  );
  assert.ok(
    drawer.includes('const val ACTIVE_TASK_DP = 38f') && drawer.includes('const val ACTIVE_BAR_DP = 3f'),
    '有清单的行 38dp：28dp 标题行 + 一层进度条',
  );
  assert.ok(drawer.includes('return withExtras(row, session, serverId, p)'), '有清单或有子代理才多包一层，serverId 用于子会话下钻');
  assert.ok(
    drawer.includes('const val TREE_INDENT_DP = 34f'),
    '树的左沿与标题对齐（12 内边距 + 12 图标 + 10 间距 = 34dp）',
  );
  assert.ok(
    drawer.includes('leftMargin = dp(TREE_INDENT_DP)'),
    '进度条走同一根左边线，两种块不该差出半格',
  );
  assert.ok(
    drawer.includes('height = dp(activeHeight(session))'),
    '行高按「标题 + 进度条 + 树」一次算清，容器不许自己 wrap',
  );
  assert.ok(
    drawer.includes('if (tasks == null && plan.listed.isEmpty()) return line'),
    '两样都没有的行仍是 28dp，不要为所有行都多包一层容器',
  );
  assert.ok(
    drawer.includes('SegmentBar(context)'),
    '抽屉要复用同一个 SegmentBar，不另画一套',
  );
});

test('进行中行接子代理：徽标在前，树只列在跑的', () => {
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  const models = read(`${NATIVE_DIR}/Models.kt`);
  const glyphs = read(`${NATIVE_DIR}/Glyphs.kt`);
  // 数据面：插件下发 agents{total,working,rows}，壳解析成 SessionRow.agents。
  assert.ok(models.includes('data class AgentProgress('), '会话行要带子代理明细');
  assert.ok(models.includes('val agents: AgentProgress? = null'), '没有子代理就是 null，整行不动');
  // 徽标 = 人形图标 + `在跑/总数`，位置在任务计数左边。
  assert.ok(glyphs.includes('class Team('), '徽标前要有那枚人形图标');
  assert.ok(glyphs.includes('class TaskList('), '任务计数前也要一枚图标，两枚成对');
  assert.ok(drawer.includes('text = "${agents.working}/${agents.total}"'), '徽标写的是在跑/总数');
  assert.ok(
    drawer.indexOf('agentBadge(agents, p)') < drawer.indexOf('Glyphs.TaskList(context, tone'),
    '子代理徽标排在任务计数左边',
  );
  // 树：缩进、每行高度、有几个在跑就列几行（用户 2026-11-20 要求去掉三条上限）。
  assert.ok(drawer.includes('const val ACTIVE_TREE_DP = 20f'), '树行 20dp');
  assert.ok(!drawer.includes('AGENT_TREE_MAX'), '树不再按条数截断：有几个在跑就列几行');
  assert.ok(!drawer.includes('还有 $hiddenRunning 个在跑'), '截断没了，收口那一行也一起删');
  assert.ok(drawer.includes('TreePlan(agents.rows.sortedByDescending { it.waiting.isNotEmpty() })'), '树吃全部在跑的行，等你回答的排最前');
  // 树上只说「谁在干」：跑完的人不占行、也不报数（用户 2026-11-17 要求）。
  assert.ok(!drawer.includes('个已结束'), '已结束的不上树，也不写一行字');
  assert.ok(drawer.includes('private class TreeElbow('), '连线是自绘的肘形，不是字符图');
  assert.ok(drawer.includes('elapsedSince(startAt'), '树上每行按它自己的开始时刻计时');
  // 颜色：浅色下 done 当文字只有 2.02:1，计数改用 lan。
  assert.ok(
    drawer.includes('val tone = if (tasks.completed > 0) p.lan else p.muted'),
    '计数文字用 lan，进度条格块仍用调色板的 done',
  );
});

test('工作区抬头右侧挂新建会话加号，点击不误触折叠', () => {
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  const glyphs = read(`${NATIVE_DIR}/Glyphs.kt`);
  const shell = nativeSource();
  // 加号是自绘图标，和别的字形同一套 dp/配色口径。
  assert.ok(glyphs.includes('class Plus('), 'Glyphs 要有加号控件');
  // 工作区行的名字左侧占满、右侧再挂加号：weight=1 的名字要给按钮留位。
  assert.ok(
    drawer.includes('wsRow.addView(plus,'),
    '工作区抬头要把加号 addView 进去，不画在名字外',
  );
  assert.ok(
    drawer.indexOf('wsRow.addView(wsName,') < drawer.indexOf('wsRow.addView(plus,'),
    '名字在左、加号在右的顺序不能反',
  );
  // 点加号只新建会话，不能顺着冒泡把工作区折叠/展开 toggle 掉。
  assert.ok(
    /plus\.setOnClickListener\s*\{/.test(drawer),
    '加号要有自己的点击处理',
  );
  // 转发给壳：带上机器 id 与工作区 id，跨机器由壳决定先切后建。
  assert.ok(
    shell.includes('fun newSession(serverId: String, workspaceId: String, agentPreset: String? = null)'),
    '壳要有 newSession 转发入口',
  );
});

test('失败态画红叉；完成/失败点过一次才移出进行中', () => {
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  const glyphs = read(`${NATIVE_DIR}/Glyphs.kt`);
  assert.ok(glyphs.includes('class Error('), 'Glyphs 要有红叉控件');
  assert.ok(
    /SessionState\.ERROR\s*->\s*Glyphs\.Error/.test(drawer),
    'stateIcon 给失败态画红叉，和下面会话列表共用',
  );
  assert.ok(
    /row\.setOnClickListener\s*\{[\s\S]{0,220}markActioned\(session\.id, session\.updatedAt\)/.test(drawer),
    '点进行中区那行要记 ack，完成/失败后才移出',
  );
});

test('启动即是空闲的老会话不进进行中，只有本轮跑过的才留到点过', () => {
  const shell = nativeSource();
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  // 0.3.119 真机炸法：冷启动 actionedAt 是空的，所有历史终态会话都算「没点过」，
  // 一次涌进进行中。前提条件是本轮真的跑过它，所以要单独登记。
  assert.ok(/private val engaged = HashSet<SessionKey>\(\)/.test(shell), 'Shell 要登记本轮见过非空闲的会话，键带机器');
  assert.ok(shell.includes('fun wasEngaged('), '要能查这条会话本轮跑过没有');
  assert.ok(
    /fun trackEngaged\([\s\S]{0,400}stateOf\(session, server\.id\) != SessionState\.IDLE[\s\S]{0,160}engaged\.add\(SessionKey\(server\.id, session\.id\)\)/.test(shell),
    '非空闲才登记，一直空闲的老会话不该登记，且按机器加会话存',
  );
  // 过滤已经搬到 shell.activeSessions()：抽屉与底栏数字共用一份判定，
  // 两处各写一遍迟早会「抽屉 3 条、底栏写 2」。
  assert.ok(drawer.includes('shell.activeSessions()'), '抽屉那一列要走共用清单');
  assert.ok(
    /SessionState\.IDLE\s*\|\|\s*\(\s*wasEngaged\(s\.id, server\.id\)\s*&&\s*!wasActioned\(s\.id, s\.updatedAt, server\.id\)\)/.test(shell),
    '进行中过滤器要先过 engaged，再看点没点过',
  );
});

test('离线机器的会话不进「进行中」：那一列只回答「现在还有什么在跑」', () => {
  // activeSessions 判定已抽到 SessionLedger，壳里只剩转发。读真实实现，不读转发壳。
  const shell = read(`${NATIVE_DIR}/SessionLedger.kt`);
  const body = shell.match(/fun activeSessions\(\)[\s\S]*?\n  \}/)?.[0] ?? '';
  assert.ok(body.length > 200, `要能定位到 activeSessions 的函数体，实际取到 ${body.length} 字符`);
  // 离线时 Rust 只能回填上次的会话缓存（stale），里面的 RUNNING 是断开那刻的状态。
  assert.ok(/if \(!server\.online\) continue/.test(body), '离线机器整台跳过，缓存里的状态不算现在');
  assert.ok(
    body.indexOf('server.online') < body.indexOf('stateOf(s, server.id)'),
    '先跳过离线机器，再判会话状态',
  );
});

test('平台上一次学到就写回地址簿：机器配置过，离线也画得出图标', () => {
  const lib = read('app/src-tauri/src/lib.rs');
  // 真值只有在线快照的 host.platform；离线时只剩地址簿这一份。
  assert.ok(lib.includes('fn adopt_platform('), '要有把平台写回地址簿的入口');
  assert.ok(
    /fn adopt_platform\([\s\S]{0,600}server\.platform = platform/.test(lib),
    '写的是地址簿条目的 platform 字段',
  );
  assert.ok(
    /fn recompute_sessions\([\s\S]{0,2500}learn_platforms\(/.test(lib),
    '聚合收口里调用，别散在某个调用点',
  );
  assert.ok(lib.includes('fn keep_learned_platform('), '网页设置页的保存不带 platform，要保住学到的值');
  assert.ok(
    /Some\(existing\) => \{[\s\S]{0,240}keep_learned_platform/.test(lib),
    'save_server_inner 命中已有条目时要先保住平台',
  );
});

test('updatedAt 取不到的会话，点过一次也要能移出', () => {
  const shell = nativeSource();
  // stamp 为 0 时旧写法「stamp > 0L && stamp <= seen」恒假，这类会话点多少次都出不去。
  assert.ok(
    /fun wasActioned\(sessionId: String, stamp: Long, serverId: String = host\.currentServerId\): Boolean \{[\s\S]{0,240}return stamp <= seen/.test(shell),
    '点过的判定不能因为 stamp 为 0 就恒假',
  );
});

test('进行中行的模型图标排在时间右边，行尾只留品牌图标', () => {
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  const body = drawer.match(/private fun activeRow\([\s\S]*?\n  \}/)?.[0] ?? '';
  assert.ok(body.length > 200, `要能定位到 activeRow 的函数体，实际取到 ${body.length} 字符`);
  const markAt = body.indexOf('row.addView(modelMark(session.model, p)');
  const clockAt = body.indexOf('row.addView(clock,');
  assert.ok(markAt > -1, '进行中行要画品牌图标');
  assert.ok(clockAt > -1, '进行中行要画已进行时间');
  assert.ok(markAt > clockAt, '品牌图标必须在时间之后添加，才会落在时间右边');
});

test('正在看的会话在「进行中」里也要高亮，两处用的是同一套当前态样式', () => {
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  // 只取 activeRow 的函数体：会话行里也有一模一样的写法，全局搜等于没验。
  const body = drawer.match(/private fun activeRow\([\s\S]*?\n  \}/)?.[0] ?? '';
  assert.ok(body.length > 200, `要能定位到 activeRow 的函数体，实际取到 ${body.length} 字符`);
  assert.ok(
    /val isCurrent = session\.id == shell\.currentSessionId/.test(body),
    '「进行中」那行也要知道自己是不是当前会话',
  );
  assert.ok(
    /if \(isCurrent\) setBackgroundDrawable\(Theme\.rounded\(p\.current\)\)/.test(body),
    '当前会话要有底衬，和下面会话列表同一个 p.current',
  );
  assert.ok(
    /if \(isCurrent\) p\.clayText else p\.ink\)/.test(body),
    '当前会话标题用 clayText，其余用主文字 ink',
  );
});