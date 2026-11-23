// 结构守卫：会话快照端点与插件接线不能被后续合并静默拆掉。
// 背景：这个仓库出现过「某次合并把增量更新分支改坏」的回归（PITFALLS §5.4），
// 端点是跨 lib/proxy/service/index 四处的接线，缺一处就表现为「抽屉永远空」，
// 而单测各自都绿——所以单独用源码断言钉住。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('端点常量只在 lib/sessions.mjs 定义一次，proxy 引用它而不是硬编码', () => {
  const sessions = read('lib/sessions.mjs');
  assert.match(sessions, /export const SESSIONS_PATH = '\/__dsh-pocket\/sessions'/);
  assert.match(sessions, /export const SESSIONS_STREAM_PATH = '\/__dsh-pocket\/sessions\/stream'/);

  const proxy = read('lib/proxy.mjs');
  assert.match(proxy, /import \{[^}]*SESSIONS_PATH[^}]*\} from '\.\/sessions\.mjs'/, 'proxy 必须从 sessions.mjs 取常量');
  assert.equal(proxy.includes("'/__dsh-pocket/sessions'"), false, 'proxy 里不许硬编码端点路径（SSOT）');
});

test('插件把中枢接进代理：createSessionsHub → createPocketService → proxy 短路', () => {
  const index = read('lib/index.js');
  assert.match(index, /import \{[^}]*createSessionsHub[^}]*\} from '\.\/sessions\.mjs'/, 'index 必须 import 中枢工厂');
  assert.match(index, /createSessionsHub\(\{/, 'index 必须真的创建中枢');
  assert.match(index, /sessions: sessionsHub/, '中枢必须传给 createPocketService');
  assert.match(index, /sessionsHub\.touch\(event\)/, 'session/event 必须把事件传给中枢，子代理/任务事件才能清进度缓存');

  const service = read('lib/service.mjs');
  assert.match(service, /sessions = null/, 'service 必须接收 sessions 选项');
  assert.match(service, /\.\.\.\(sessions \? \{ sessions \} : \{\}\)/, 'service 必须把中枢透传给代理');

  const proxy = read('lib/proxy.mjs');
  assert.match(proxy, /if \(sessions\) \{/, 'proxy 必须有本地短路分支');
  assert.match(proxy, /sessions\.handleRequest\(req, res\)/, 'proxy 必须把请求交给中枢');
});

test('壳侧的 Rust 端点常量与插件同值（跨语言 SSOT）', () => {
  const sessions = read('lib/sessions.mjs');
  const declared = sessions.match(/export const SESSIONS_PATH = '([^']+)'/)?.[1];
  assert.ok(declared, 'lib/sessions.mjs 必须声明 SESSIONS_PATH');

  const rust = read('app/src-tauri/src/lib.rs');
  const used = rust.match(/const SESSIONS_PATH: &str = "([^"]+)"/)?.[1];
  assert.equal(used, declared, 'Rust 拉快照的路径必须与插件端点一致，改了要两边一起改');
  assert.match(rust, /token=\{\}/, '壳没有 sessionKey，只能用 ?token=<PIN> 过鉴权');
});

test('中枢里的取数走宿主服务，且对老版本降级而不是抛错', () => {
  const index = read('lib/index.js');
  assert.match(index, /hostSessionsSource\(ctx\)/, 'index 必须用适配层接宿主，不自己拼取数逻辑');

  const sessions = read('lib/sessions.mjs');
  // 服务可以按需经 ctx.get() 解析（早期 apply 时宿主还没挂服务），也可以直接取属性；
  // 两种写法都算「走宿主服务」，但不能绕过适配层自己拼取数。
  assert.match(sessions, /svc\('sessionController'\)|ctx\?\.sessionController/, '会话列表来自宿主 sessionController');
  assert.match(sessions, /svc\('workspaceRegistry'\)|ctx\?\.workspaceRegistry/, '工作区与归档集合来自 workspaceRegistry');
  assert.match(sessions, /archivedSessionIds/, '归档过滤必须用注册表的归档集合');
  assert.equal(/archivedSessionIds[^\n]*\.push|archiveSession\(/.test(sessions), false, '插件不主动归档，只读');
});

// 方案 B：壳作为客户端订阅每台机器的 SSE 推流。整条链路过去没人消费（抽屉冻在注入快照），
// 这里钉住「消费端存在」这件事——只钉服务端接线、不钉消费端，正是旧守卫全绿却功能坏掉的原因。
test('壳订阅每台机器的推流端点：跨语言 SSOT + token + app 头 + 只设读超时', () => {
  const sessions = read('lib/sessions.mjs');
  const declared = sessions.match(/export const SESSIONS_STREAM_PATH = '([^']+)'/)?.[1];
  assert.ok(declared, 'lib/sessions.mjs 必须声明推流端点');
  const rust = read('app/src-tauri/src/lib.rs');
  assert.equal(
    rust.match(/const SESSIONS_STREAM_PATH: &str = "([^"]+)"/)?.[1], declared,
    'Rust 订阅的路径必须与插件推流端点一致（改了要两边一起改）'
  );
  assert.match(rust, /fn sessions_stream_url\(base: &str, pin: &str\)/, '推流地址要由壳拼、带 ?token=<PIN>');
  assert.match(rust, /fn spawn_sessions_subscribers\(/, '要有订阅连接池的管理线程（按地址簿增删/切网重连）');
  assert.match(rust, /fn subscribe_sessions\(/, '每台机器一条长连接订阅线程');
  const subBody = rust.slice(rust.indexOf('fn subscribe_sessions('));
  assert.match(subBody.slice(0, 1400), /polling_paused/, '后台挂起时订阅线程要收流/不连');

  // §1.12：?token= 重连会重复携带 PIN，必须带 x-dsh-pocket-app 把 App 后台请求排除在密码限速外，
  // 否则 PIN 过期时重连风暴会把 IP 锁死（源码安全审计「?token= 计入密码尝试」）。
  const streamBody = rust.slice(rust.indexOf('fn stream_sessions('));
  assert.match(streamBody.slice(0, 900), /app_tagged\(/, '订阅请求必须带 x-dsh-pocket-app 头');
  assert.match(streamBody.slice(0, 900), /timeout_read\(/, 'SSE agent 只设读超时，靠 20s 心跳续命');
  assert.match(streamBody.slice(0, 900), /timeout_connect\(/, 'SSE agent 要设连上超时');
  assert.doesNotMatch(streamBody.slice(0, 900), /\.timeout\(Duration::from_millis\(SESSIONS/, '绝不能给 SSE 长连接设整体 .timeout()（会掐断流）');
});

// 安卓原生视图下页面 visibilitychange 不落本地页，后台/前台必须走 Activity 生命周期
// → 原生桥 → Rust 的 apply_polling_paused。这条链断在任何一处，后台就收不掉 SSE 长连接。
test('前后台收线：Activity 生命周期经原生桥调 apply_polling_paused（跨语言）', () => {
  const rust = read('app/src-tauri/src/lib.rs');
  assert.match(rust, /pub\(crate\) fn apply_polling_paused\(st: &mut AppState, paused: bool\)/, 'Rust 要有共用实体，Tauri 命令与原生桥不能各写一份');
  assert.match(rust, /st\.sessions_bus\.bump_gen\(\)/, '切前后台要 bump gen 让订阅线程按新 gen 重连');
  assert.match(rust, /st\.artifacts_bus\.bump_gen\(\)/, '产物订阅也要一起 bump，别只重连会话');

  const bridge = read('app/src-tauri/src/native_bridge.rs');
  assert.match(bridge, /"shell\.setPollingPaused" => Some\(Method::SetPollingPaused\)/, '原生桥必须路由这个方法');
  assert.match(bridge, /crate::apply_polling_paused\(&mut st, paused\)/, '桥必须转调共用实体，不要复制状态逻辑');

  const shell = read('app/src-tauri/android/native/NativeShell.kt');
  assert.match(shell, /fun setPollingPaused\(paused: Boolean\)/, 'Kotlin 壳要有这个方法');
  assert.match(shell, /submit\("shell\.setPollingPaused"/, 'Kotlin 要经桥提交，别直接写本地状态');

  // 只钉 patch 脚本源（gen/ 是构建时生成、被 gitignore，不能作为断言对象）。
  const patch = read('tools/patch-android-gradle.mjs');
  assert.match(patch, /shell\?\.setPollingPaused\(false\)/, 'onResume 要通知 Rust 回前台重连');
  assert.match(patch, /shell\?\.setPollingPaused\(true\)/, 'onPause 要通知 Rust 后台收线');
});

test('聚合收口到一处：SSE 信号触发真 diff，补推到远程页 window.__pocketSessions', () => {
  const rust = read('app/src-tauri/src/lib.rs');
  assert.match(rust, /fn recompute_sessions\(/, 'collect → diff → 写回 → emit → eval 补推只在这一处');
  assert.match(rust, /fn sessions_signature\(/, '真 diff 要去掉每轮都变的 at，否则「变了才发」恒真');
  assert.match(rust, /fn push_sessions_snapshot\(/, '远程页没有 Tauri IPC，必须用 eval 补推全量快照');
  assert.match(rust, /window\.__pocketSessions = /, '补推写进 window.__pocketSessions');
  const sync = rust.slice(rust.indexOf('fn spawn_sessions_sync('));
  assert.match(sync.slice(0, 900), /recompute_sessions\(/, '同步循环只委托给聚合点，不自己拼 emit');
  assert.match(sync.slice(0, 900), /bus\.wait\(/, '同步循环等 SSE 信号或低频兜底，不再死睡 10s');
  assert.doesNotMatch(rust, /let text = payload\.to_string\(\);\s*\n\s*if text != last/, '不许再用带 at 的整串比 diff');
});
