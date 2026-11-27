import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const NATIVE_DIR = 'app/src-tauri/android/native';

const nativeFiles = () => readdirSync(new URL(`../../${NATIVE_DIR}`, import.meta.url)).filter((f) => f.endsWith('.kt'));
const nativeSource = () => nativeFiles().map((f) => read(`${NATIVE_DIR}/${f}`)).join('\n');

test('原生壳的 Kotlin 源码放在入库目录里，不在 gen/ 下', () => {
  const files = nativeFiles();
  // gen/ 整个目录在 .gitignore 里，且每次 npm run android 由 patch-android-gradle.mjs 重新铺开。
  // 写在那儿等于下次构建就消失，所以源码必须有一份入库的家。
  assert.ok(files.length >= 10, `原生壳至少要有十个 Kotlin 文件，实际 ${files.length}`);
  for (const need of [
    'NativeShell.kt',
    'NativeShellBridge.kt',
    'NativeShellSink.kt',
    'TopBarView.kt',
    'DrawerView.kt',
    'SettingsView.kt',
    'AddServerDialog.kt',
    'UpdateDialog.kt',
    'Models.kt',
    'Theme.kt',
  ]) {
    assert.ok(files.includes(need), `${NATIVE_DIR} 里缺 ${need}`);
  }
});

test('构建脚本把原生壳源码铺进 gen/，并清掉源目录已不存在的类', () => {
  const script = read('tools/patch-android-gradle.mjs');
  assert.ok(script.includes('android/native'), '构建脚本要读 app/src-tauri/android/native');
  assert.ok(script.includes('readdirSync'), '构建脚本要枚举源目录，而不是写死文件名清单');
  assert.ok(
    script.includes('rmSync') || script.includes('unlinkSync'),
    '源目录里删掉的类必须同步从 gen/ 删掉，否则旧类会跟着打包',
  );
  assert.ok(script.includes('原生壳 Kotlin 同步完成'), '构建脚本要有可核对的输出行');
});

test('JNI 符号与反射入口不会被混淆', () => {
  const pro = read('tools/patch-android-gradle.mjs');
  assert.ok(
    pro.includes('com.yekz.dshpocket.native.NativeShellBridge'),
    'proguard 必须保住 NativeShellBridge：JNI 按类名 + 方法名找符号，改名就找不到',
  );
  assert.ok(
    pro.includes('com.yekz.dshpocket.native.NativeShellSink'),
    'proguard 必须保住 NativeShellSink：Rust 用反射调它的静态 onEvent',
  );
  const sink = read(`${NATIVE_DIR}/NativeShellSink.kt`);
  assert.ok(sink.includes('fun onEvent'), 'NativeShellSink 要有静态 onEvent 供 Rust 反射调用');
  assert.ok(sink.includes('Looper.getMainLooper()'), 'Rust 从后台线程来，回调必须切回主线程');
});

test('Kotlin 调用的每个 shell 方法，Rust 侧都能路由', () => {
  const bridge = read('app/src-tauri/src/native_bridge.rs');
  const routed = new Set([...bridge.matchAll(/"(shell\.[A-Za-z]+)"\s*=>/g)].map((m) => m[1]));
  const called = new Set(
    [...nativeSource().matchAll(/submit\(\s*"(shell\.[A-Za-z]+)"/g)].map((m) => m[1]),
  );
  assert.ok(called.size > 0, 'Kotlin 侧至少要真的调一个 shell 方法');
  for (const name of called) {
    assert.ok(routed.has(name), `Kotlin 调了 ${name}，但 native_bridge::route 不认它——点了会没反应`);
  }
});

test('新建会话桥：Kotlin 转发、Rust 路由、跨机器先切后建都齐', () => {
  const bridge = read('app/src-tauri/src/native_bridge.rs');
  const rust = read('app/src-tauri/src/lib.rs');
  const shell = nativeSource();
  // Kotlin 侧转发到 shell.newSession。
  assert.ok(
    /submit\(\s*"shell\.newSession"/.test(shell),
    '新建会话要走 shell.newSession 桥',
  );
  // Rust 侧能路由。
  assert.ok(
    /"shell\.newSession"\s*=>\s*Some\(Method::NewSession\)/.test(bridge),
    'native_bridge 要路由 shell.newSession',
  );
  // 跨机器：new_session_inner 里，页面不在目标机器时走 connect_to 导航过去，
  // 并把「新建会话」待办排在 pending 里，等页面加载完由 on_page_load 补建。
  assert.ok(
    /fn new_session_inner\(/.test(rust),
    'Rust 要有新建会话实体，与 open_session_inner 同源',
  );
  assert.ok(
    /new_session_js\(/.test(rust),
    '页面加载完要注入新建会话脚本',
  );
});

test('原生顶栏与抽屉由 MainActivity 挂到 decorView 上', () => {
  const script = read('tools/patch-android-gradle.mjs');
  // MainActivity.kt 是脚本里的一段模板字符串，改 gen/ 里的实体文件下次构建就被冲掉。
  assert.ok(script.includes('installNativeShell'), 'MainActivity 模板要挂原生壳');
  assert.ok(script.includes('NativeShell('), 'MainActivity 模板要 new 一个 NativeShell');
  assert.ok(script.includes('shell?.openDrawer()'), '左边缘手势要开原生抽屉');
  assert.ok(script.includes('shell?.handleBack()'), '返回键要先问原生壳（抽屉、设置优先）');
});

test('安卓上把注入的 Web 立面藏起来，桌面照旧', () => {
  const rust = read('app/src-tauri/src/lib.rs');
  assert.ok(rust.includes('#__pocket_drawer'), '移动端要藏掉注入的 Web 抽屉');
  assert.ok(rust.includes('#__pocket_bar'), '移动端要藏掉注入的 Web 底栏');
  assert.ok(
    rust.includes('const NATIVE_SHELL_LOCAL_JS'),
    '落到本地页时要挂 native-shell 标记，否则原生顶栏下面还压着一条 Web 顶栏',
  );
  assert.ok(
    /#\[cfg\(not\(mobile\)\)\][\s\S]{0,120}const NATIVE_SHELL_(CSS|LOCAL_JS): &str = "";/.test(rust),
    '桌面端必须是空串：桌面仍用注入那套壳，藏了就什么都没有了',
  );
});

test('原生视图只用框架控件，不引入第二套 UI 栈', () => {
  // 注释里提到某个控件名不算使用，先去掉行注释再判。
  const src = nativeSource().replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const banned of ['RecyclerView', 'ConstraintLayout', 'com.google.android.material', 'AlertDialog']) {
    assert.ok(!src.includes(banned), `原生壳里不要用 ${banned}：多一套依赖就多一份体积和一份不一致`);
  }
});

test('抽屉与设置的重绘是幂等的，不看每轮都变的字段', () => {
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  assert.ok(/fun signature\(/.test(drawer), '抽屉要有签名比较，而不是每次都整树重建');
  assert.ok(/lastSig/.test(drawer), '抽屉要记住上一次的签名，相同就早返回');
  const sig = drawer.slice(drawer.indexOf('private fun signature'));
  assert.ok(!/snapshot\.at/.test(sig.slice(0, 400)), '签名里不能含 snapshot.at：它每轮都变，等于没有签名');
  const settings = read(`${NATIVE_DIR}/SettingsView.kt`);
  assert.ok(settings.includes('cardsBox'), '设置页重绘只该重建卡片区');
});

test('地址簿字段与抽屉层级只有一份清单', () => {
  const rust = read('app/src-tauri/src/native_bridge.rs');
  const fields = rust.match(/pub const SERVER_FIELDS: \[&str; \d+\] = \[([^\]]+)\]/);
  assert.ok(fields, 'native_bridge 要导出 SERVER_FIELDS，两端都读它');
  const names = [...fields[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);

  // 原生添加/编辑对话框拼的 JSON 键必须与清单逐字一致：漏一个的表现是
  // 「编辑后密码没了」或「改了名顶栏不变」，都不会报错。
  const dialog = read(`${NATIVE_DIR}/AddServerDialog.kt`);
  const written = [...dialog.matchAll(/put\("([^"]+)"/g)].map((m) => m[1]);
  for (const name of names) {
    assert.ok(written.includes(name), `原生对话框没写 ${name}，这个字段会在保存时丢掉`);
  }
  for (const name of written) {
    assert.ok(names.includes(name), `原生对话框写了 ${name}，但 SERVER_FIELDS 里没有——Rust 那边不认`);
  }

  assert.match(
    rust,
    /pub const DRAWER_LEVELS: \[&str; 3\] = \["server", "workspace", "session"\]/,
    '抽屉层级要有一份清单（机器 → 工作区 → 会话）',
  );
});

test('数据桥不排队：一条卡住的请求不挡住后面的所有调用', () => {
  const bridge = read(`${NATIVE_DIR}/NativeShellBridge.kt`);
  // 单线程执行器曾经让真机表现成「抽屉永远空着、点了没反应」：
  // 一条连不上上游的 connect 卡住，抽屉的 sessions 就排它后面。
  assert.match(bridge, /Executors\.newCachedThreadPool/, '桥要用并发执行器');
  assert.doesNotMatch(bridge, /newSingleThreadExecutor/, '桥不能再退回单线程');

  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  // 地址簿里有机器、会话还没拉回来时，不能写「还没有添加电脑」——那是假消息。
  assert.match(drawer, /pendingServer\(/, '空快照时要画机器骨架行');
  assert.match(drawer, /正在读取会话/, '骨架行要说明在等什么');
});

test('正文视窗的圆角画在抽屉右缘外侧的角楔上，抽屉自己保持直角', () => {
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  // 0.3.98 把圆角画在抽屉自己身上：抽屉贴屏幕左缘，圆了只会把屏幕边缘切出一条缝，
  // 要圆的是拉开后露出来的正文视窗。现在改成抽屉直角 + 右缘外侧两枚角楔。
  assert.doesNotMatch(drawer, /cornerRadii/, '抽屉不能再自己带圆角，圆角归正文视窗');
  assert.doesNotMatch(drawer, /clipToOutline\s*=\s*true/, '抽屉不能整体裁剪：会把自己右缘外侧的角楔裁掉');
  assert.match(drawer, /class CornerWedge\(/, '要有画角楔的那个 View');
  assert.match(drawer, /RadialGradient\(/, '角楔用径向渐变抠出四分之一圆');
  assert.match(drawer, /atTop = true[\s\S]*atTop = false/, '上下两枚角楔都要挂上');
  assert.match(drawer, /rightMargin = -dp\(WEDGE_DP\)/, '角楔要压在抽屉右缘外侧，不能占抽屉自己的宽度');
  assert.match(drawer, /const val WEDGE_DP = 18f/, '角楔边长要与远程页 CSS 的 18px 对齐');
});

test('两侧抽屉互斥，位移合成一条落到 View 上', () => {
  const shell = nativeSource();
  // 各推各的 translationX 时后写的会顶掉先写的：两个抽屉同时开着就只剩一边生效，
  // 另一边看着像「盖住」。所以位移必须先合成成 leftPx - rightPx 再落 View。
  assert.ok(shell.includes('if (rightOpen) closeRightDrawer()'), '开左侧抽屉要先收起右侧面板');
  assert.ok(shell.includes('if (drawerOpen) closeDrawer()'), '开右侧面板要先收起左侧抽屉');
  assert.ok(shell.includes('private fun applyShift('), '两侧位移要合成一条再落 View');
  assert.ok(shell.includes('private var leftPx'), '左侧位移要单独记着');
  assert.ok(shell.includes('private var rightPx'), '右侧位移要单独记着');
  assert.ok(
    /fun pushRight\(px: Float[\s\S]{0,200}rightPx = px\.coerceIn[\s\S]{0,80}applyShift\(durationMs\)/.test(shell),
    'pushRight 只记右位移并交给 applyShift，不要自己写 translationX',
  );
  assert.ok(
    /fun pushDrawer\(px: Float[\s\S]{0,200}leftPx = px\.coerceIn/.test(shell),
    'pushDrawer 只记左位移并交给 applyShift',
  );
});

test('拖动没过阈值时面板滑回去，不停成半开', () => {
  const shell = nativeSource();
  // 拖动期 rightOpen 一直是 false（避免中途写错状态），所以松手没过阈值时
  // settleRight(false) 不能直接转给 closeRightDrawer——它开头按「本来就开着」提前返回，
  // 面板就停在半开状态。这条分支必须自己把面板 animate 回屏外并收起。
  assert.ok(
    /fun settleRight\(open: Boolean\)[\s\S]{0,900}panel\.animate\(\)\.translationX\(width\)/.test(shell),
    'settleRight 要能把半开的面板滑回屏外',
  );
  assert.ok(
    /panel\.animate\(\)\.translationX\(width\)[\s\S]{0,200}visibility = View\.GONE/.test(shell),
    '滑回屏外之后要收起来',
  );
});

test('原生关掉右抽屉时把页面开关状态一起收回', () => {
  const shell = nativeSource();
  // 返回键与面板上的 × 都是从原生直接关的，不回调页面的话 rOpen 会一直是 true，
  // 之后再想拉开会被 openRight() 的提前 return 挡住，表现成「点了没反应」。
  assert.ok(shell.includes('__pocketRightDrawer&&window.__pocketRightDrawer.sync(false)'), '原生关闭要通知页面');
  const facade = read('app/src-tauri/src/lib.rs');
  assert.ok(facade.includes('sync: function (open)'), '页面要提供 sync 供原生回调');
  assert.ok(facade.includes('rDrawer.style.display = \'none\''), '原生面板在画时，网页版那份要用内联样式藏掉');
});

test('积分面板按内容去重，锁屏时长的秒级刷新不会整屏重建', () => {
  const view = read(`${NATIVE_DIR}/RightDrawerView.kt`);
  assert.ok(view.includes('totals.toString()'), '签名要基于内容');
  assert.ok(!view.includes('at.toString() + "|"'), '签名不能基于 at：插件 2 秒刷一次时间戳，按它比对就是 2 秒整屏重建一次');
  // B 版：时间下沉到两块标题行，各带各的（artifactAt / creditsAt），签名仍只看内容。
  // 内容没变时走 refreshSectionTimes 单独刷两块时间，不再重建列表。
  assert.ok(view.includes('artifactAt') && view.includes('creditsAt'), '两块标题各带自己的更新时间');
  assert.ok(
    /if \(sig == signature\)[\s\S]{0,200}refreshSectionTimes\(\)/.test(view),
    '内容没变时也要刷两块时间，否则标题行的时间会冻住',
  );
  assert.ok(!view.includes('atText'), '旧的共用顶栏时间 atText 要删掉');
});

test('limit 为 JSON null 时不把字面量 null 画到屏幕上', () => {
  const view = read(`${NATIVE_DIR}/RightDrawerView.kt`);
  assert.ok(view.includes('private fun str('), '要有把 JSON null 归一成空串的读取函数');
  assert.ok(view.includes('if (v == "null"'), 'optString 遇到 JSON null 会返回字符串 null');
  assert.ok(view.includes('val limit = str(a, "limit")'), 'limit 必须走归一化读取');
});

test('右面板打开仍通知页面：页面 rightSet 只是旧插件兜底路', () => {
  const shell = nativeSource();
  const facade = read('app/src-tauri/src/lib.rs');
  // 现象：App 级手势接管后右抽屉拉得开，里面空白、也不能滚。页面不知道原生把它拉开了，
  // 它的 renderCredits() → rightSet() 是旧插件兜底路，仍要通知（host 事件是新的权威路）。
  assert.ok(
    shell.includes('window.__pocketRightDrawer.sync(true)'),
    'openRightDrawer 要回调页面，否则 rOpen 一直是 false、定时器也不起',
  );
  assert.ok(
    shell.includes('window.__pocketDrawer.sync(true)') &&
      shell.includes('window.__pocketDrawer.sync(false)'),
    '左抽屉同理：页面布尔要跟着原生开关走',
  );
  assert.ok(
    facade.includes('renderCredits();') && facade.includes('rTimer = setInterval'),
    'sync(true) 要补一帧并起表，不然旧插件兜底路要等 2 秒才有内容',
  );
});

test('右侧栏四角是直角', () => {
  const view = read(`${NATIVE_DIR}/RightDrawerView.kt`);
  const facade = read('app/src-tauri/src/lib.rs');
  assert.ok(!view.includes('leftRounded'), '原生面板不再画圆角');
  assert.ok(!view.includes('setCornerRadii'), '连圆角数组也不留');
  assert.ok(
    !facade.includes('border-left:1px solid var(--bar-line);border-radius'),
    '网页版那份同理：面板是整块画布，圆角会在屏幕边缘切出缝',
  );
});

test('nodata 降级为积分区一行说明，不再清空产物区', () => {
  const facade = read('app/src-tauri/src/lib.rs');
  const view = read(`${NATIVE_DIR}/RightDrawerView.kt`);
  // 页面的 nodata 标记只作旧插件兜底，host 快照优先。关键回归：旧 nodata 分支
  // 先 removeAllViews 再只画一段说明后 return，把上方的会话产物一起抹掉，
  // 这正是「超时清空产物区」。现在产物区照常绘制，nodata 只是积分区的一行 note。
  assert.ok(
    facade.includes('nat.rightSet(\'{"nodata":true}\')'),
    '旧插件页面仍推 nodata 标记，原生要认下来做兜底',
  );
  assert.ok(view.includes('optBoolean("nodata"'), '仍按标记分流');
  assert.ok(view.includes('fun nodataNote()'), '要有对应的一段说明');
  assert.ok(
    /val nodata = !useHost && data != null && data\.optBoolean\("nodata", false\)/.test(view),
    'nodata 只在页面兜底路认，host 快照优先',
  );
  assert.ok(
    /if \(nodata\)[\s\S]{0,120}body\.addView\(nodataNote\(\)\)/.test(view),
    'nodata 说明降级为积分区的一行 note',
  );
  assert.ok(
    /body\.addView\(artifactsSection(?:,|\))/.test(view),
    '产物区照常 addView，不受 nodata 影响',
  );
});

test('会话失败信号：error 进 ERROR 态，点过后降回 IDLE', () => {
  const models = read(`${NATIVE_DIR}/Models.kt`);
  const shell = nativeSource();
  assert.ok(/enum class SessionState\s*\{[^}]*\bERROR\b/.test(models), 'SessionState 要有 ERROR 失败态');
  assert.ok(models.includes('val error: String'), 'SessionRow 要带 error 字段');
  assert.ok(models.includes('error = Json.str(o, "error")'), '解析快照时读出 error');
  assert.ok(
    /session\.error\.isNotEmpty\(\)[\s\S]{0,160}SessionState\.ERROR/.test(shell),
    'stateOf 要按 error 判 ERROR',
  );
  assert.ok(
    shell.includes('wasActioned(session.id, session.updatedAt, serverId)'),
    '点过的终态会话要能降回 IDLE',
  );
  assert.ok(shell.includes('fun markActioned('), '要有记「点过」的入口');
});

test('跨机器通知：后台时按事件类型发系统通知，前台仍走对话框', () => {
  const files = nativeFiles();
  assert.ok(files.includes('NoticePost.kt'), '壳自己发通知的入口要单独成文件（渠道与偏好都在这儿）');
  const notice = read(`${NATIVE_DIR}/NoticePost.kt`);
  // 渠道 id 只从 MainActivity 的常量取，通知偏好走 App 级开关：两处都是 SSOT，不能抄字符串。
  assert.ok(notice.includes('object NoticePost'), '要有一个可复用的投递入口');
  assert.ok(notice.includes('NotifyPrefs.shouldPost'), '投递前先过 App 级开关');
  assert.ok(notice.includes('areNotificationsEnabled'), '系统里整体关掉通知时不要硬弹');
  assert.ok(notice.includes('MainActivity.CHANNEL_ASK'), '渠道 id 从 MainActivity 的常量取');

  const shell = nativeSource();
  assert.ok(shell.includes('fun setForeground('), '壳要知道自己在不在前台');
  assert.ok(/SessionState\.ERROR\s*->\s*"error:/.test(shell), '失败也要发一次通知，别只在抽屉里画红叉');
  assert.ok(/fun noticeKindOf\(/.test(shell), 'ASK 要按 waitKind 分流到 ask/plan/approval 三个渠道');
  assert.ok(/NoticePost\.post\(/.test(shell), 'maybeAlert 命中后要真发系统通知');
  assert.ok(
    /!foreground[\s\S]{0,400}NoticePost\.post\(/.test(shell),
    '只有 App 在后台才发系统通知：前台已经弹了对话框，再响一次是重复提醒',
  );
  assert.ok(
    /server\.id != (?:host\.)?currentServerId[\s\S]{0,300}NoticePost\.post\(/.test(shell),
    '正在看的那台交给页面自己的轮询，壳不要发第二条',
  );

  const models = read(`${NATIVE_DIR}/Models.kt`);
  assert.ok(models.includes('val waitKind: String'), 'SessionRow 要带 waiting 的类型');
  assert.ok(models.includes('waitKind = Json.str(o, "waitKind")'), '解析快照时读出 waitKind');

  const activity = read('tools/patch-android-gradle.mjs');
  assert.ok(/onResume\(\)[\s\S]{0,400}setForeground\(true\)/.test(activity), 'onResume 置前台');
  assert.ok(/onPause\(\)[\s\S]{0,300}setForeground\(false\)/.test(activity), 'onPause 置后台');
});

// ---------- 会话产物：原生事件与解析 ----------

test('产物事件从 Rust 到 Kotlin 全链路接线：kind、解析、抽屉刷新', () => {
  const sink = read(`${NATIVE_DIR}/NativeShellSink.kt`);
  const shell = nativeSource();
  const models = read(`${NATIVE_DIR}/Models.kt`);
  // kind 常量必须与 Rust KIND_ARTIFACTS 同值，否则 push_event 发过来没人认。
  assert.ok(
    /const val KIND_ARTIFACTS = "artifacts"/.test(sink),
    'NativeShellSink 要有 KIND_ARTIFACTS="artifacts"，与 Rust 同值',
  );
  // onEvent 要接住这条事件并解析、推给抽屉。
  const ev = shell.slice(shell.indexOf('override fun onEvent'));
  assert.ok(/KIND_ARTIFACTS ->/.test(ev), 'onEvent 要处理 KIND_ARTIFACTS');
  assert.ok(/ArtifactParser\.parseArtifacts\(/.test(ev), '事件载荷要经 ArtifactParser 解析');
  assert.ok(/renderArtifacts\(/.test(ev), '解析结果要推给右抽屉');
  // 解析器字段与 Task 1 产物项一一对应；走容错的 Json helper，不裸 getString。
  assert.ok(/object ArtifactParser/.test(models), 'Models.kt 要有 ArtifactParser');
  assert.ok(/fun parseArtifacts\(/.test(models), 'ArtifactParser 要有 parseArtifacts');
  assert.ok(/data class Artifact/.test(models), '要有产物的 data class');
  for (const field of ['path', 'name', 'source']) {
    assert.ok(
      new RegExp(`Json\\.str\\([^,]+, "${field}"\\)`).test(models),
      `解析器要用 Json.str 容错读 ${field}`,
    );
  }
});

test('原生产物下载路径与 Rust/JS 同源，且走已路由的 openExternal', () => {
  const src = nativeSource();
  const shell = nativeSource();
  const rust = read('app/src-tauri/src/lib.rs');
  const js = read('lib/artifacts.mjs');
  // 三处同一路径字面量：Rust 常量、JS 常量、Kotlin 常量。本守卫负责比对 Kotlin 一端。
  assert.match(rust, /const FILE_DOWNLOAD_PATH: &str = "\/__dsh-pocket\/file";/);
  assert.match(js, /FILE_DOWNLOAD_PATH\s*=\s*'\/__dsh-pocket\/file'/);
  assert.match(src, /\/__dsh-pocket\/file/, 'Kotlin 侧下载路径要与 Rust/JS 同值');
  // 点击用 openExternal（ACTION_VIEW → 系统下载器），不引入新路由 / 新权限。
  assert.ok(
    /shell\.openExternal\(/.test(src),
    '产物行点击要交系统打开：复用已路由的 shell.openExternal',
  );
  // 绝对回环 URL：ACTION_VIEW 没有 WebView cookie，token 由 LineRelay 自动补。
  // 多机时必须按机器取槽位（A=127.0.0.1 / B=127.0.0.2），不能用全局 relayPort，
  // 否则机器 B 的产物链接打进 A 槽 → 下错文件或 401。
  assert.ok(
    /LineRelay\.forMachine\(currentServerId\)/.test(shell),
    '下载链接要按当前机器取对应中继槽位，不能只用全局 relayPort',
  );
  assert.ok(
    /http:\/\/\$\{instance\.ip\}:\$port/.test(shell),
    '回环 URL 要用该机器槽位的 ip:port',
  );
});

// ---------- 机器积分：原生事件、按机器选快照、签名去重 ----------

test('积分事件 kind 与 Rust 同值，解析与刷新链路齐全', () => {
  const sink = read(`${NATIVE_DIR}/NativeShellSink.kt`);
  const events = read(`${NATIVE_DIR}/ShellEvent.kt`);
  const models = read(`${NATIVE_DIR}/Models.kt`);
  const shell = nativeSource();
  // kind 必须与 Rust KIND_CREDITS 同值，否则 push_event 发过来没人认。
  assert.ok(
    /const val KIND_CREDITS = "credits"/.test(sink),
    'NativeShellSink 要有 KIND_CREDITS="credits"，与 Rust 的 KIND_CREDITS 同值',
  );
  assert.ok(
    /data class Credits\(/.test(events),
    'ShellEvent 要有 Credits 事件',
  );
  assert.ok(
    /NativeShellSink\.KIND_CREDITS -> ShellEvent\.Credits\(/.test(events),
    'Router 要把 credits 载荷解析成 ShellEvent.Credits',
  );
  assert.ok(/object CreditParser/.test(models), 'Models.kt 要有 CreditParser');
  assert.ok(/data class CreditServer\(/.test(models), '要有 CreditServer');
  assert.ok(
    /val platform:/.test(models) && /val snapshotJson:/.test(models),
    'CreditServer 要带 platform 与 snapshotJson',
  );
  assert.ok(
    /Json\.str\(o, "snapshot"/.test(models),
    'snapshot 走 Json 容错读（对象转字符串 / 字符串 / 缺失都能接）',
  );
  assert.ok(
    /fun renderHostCredits\(/.test(shell),
    '壳要提供 host 积分入口，页面 rightSet 不再是唯一数据源',
  );
});

test('积分按 currentServerId 选机器，认了机器后不拿别台快照', () => {
  const shell = nativeSource();
  const block = shell.slice(
    shell.indexOf('is ShellEvent.Credits ->'),
    shell.indexOf('ShellEvent.Ready ->'),
  );
  assert.ok(block.includes('hostCreditsServers = event.servers'), 'Credits 事件要存全机器快照');
  assert.ok(block.includes('applyHostCredits()'), '事件触发按机器重画');
  const helper = shell.slice(
    shell.indexOf('private fun applyHostCredits('),
    shell.indexOf('private fun applyNav('),
  );
  assert.ok(helper.includes('currentServerId'), '选机器按 currentServerId');
  assert.ok(
    /firstOrNull \{[^}]*it\.id == (?:host\.)?currentServerId/.test(helper),
    '先按当前机器 id 选那一行',
  );
  assert.ok(
    /if \(currentServerId\.isNotEmpty\(\)\)/.test(helper),
    '有当前机器 id 时只选它那一行',
  );
  assert.ok(helper.includes('renderHostCredits('), '选出的快照交给右抽屉');
  assert.ok(
    /renderHostCredits\(chosen\?\.snapshotJson \?: "", chosen\?\.error \?: "", chosen\?\.at \?: 0L\)/.test(helper),
    'snapshotJson / error / at 三件都透传给右抽屉',
  );
  // 切机器（nav、页面报目标、开会话回包）都要重画，否则右栏停在上一台。
  assert.ok(
    (shell.match(/applyHostCredits\(\)/g) || []).length >= 4,
    'Credits 事件 + nav + 页面报目标 + 开会话回包都要重画积分',
  );
});

test('签名纳入 host 积分内容，但忽略 at', () => {
  const view = read(`${NATIVE_DIR}/RightDrawerView.kt`);
  assert.ok(view.includes('hostSnapshotJson'), '右抽屉要存 host 快照状态');
  assert.ok(view.includes('useHost'), 'host 快照优先于页面兜底快照');
  const sig = view.slice(view.indexOf('val sig ='), view.indexOf('if (sig == signature)'));
  assert.ok(sig.includes('hostError'), '签名纳入 host 错误内容');
  assert.ok(sig.includes('totalsStr'), '签名纳入积分内容');
  assert.ok(sig.includes('artifactsSig'), '签名纳入产物内容');
  assert.doesNotMatch(
    sig,
    /hostAt|creditsAt|artifactAt|optLong\("at"|at\.toString/,
    '签名里不出现任何 at 时间戳，否则 2 秒一刷就整屏重建',
  );
});

test('产物与积分都不许退到别的机器：503 只属于它的机器', () => {
  const view = read(`${NATIVE_DIR}/RightDrawerView.kt`);
  const shell = nativeSource();
  const artifactFn = view.slice(
    view.indexOf('private fun currentArtifacts()'),
    view.indexOf('private fun paint()'),
  );
  assert.ok(
    artifactFn.includes('it.id == want'),
    '产物必须按当前机器 id 选行',
  );
  assert.match(
    artifactFn,
    /if \(want\.isNotEmpty\(\)\) return artifactServers\.firstOrNull \{ it\.id == want \}/,
    '认了当前机器后只取它那一行，不许再退到别台的非空 / 错误行',
  );

  const creditsFn = shell.slice(
    shell.indexOf('private fun applyHostCredits()'),
    shell.indexOf('private fun applyNav('),
  );
  assert.doesNotMatch(
    creditsFn,
    /snapshotJson\.isNotBlank\(\)/,
    '积分也不许退到别的机器：当前机器没快照就显示它自己的错误 / 空态',
  );
});
