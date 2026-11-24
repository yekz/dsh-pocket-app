import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readNative } from '../helpers/native-source.js';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

// 视图模式（原生聊天页 / 网页版）切换的跨层契约。
// Rust settings.json 是唯一权威：网页模式下 WebView 停在远程页，本地页的
// localStorage 根本加载不到，只有壳侧能持久化并让 Kotlin 顶栏读到。

test('Rust 视图模式只认 native/web，设置里有 view_mode 字段', () => {
  const rust = read('app/src-tauri/src/lib.rs');
  assert.match(rust, /fn normalize_view_mode\(s: &str\)/, '要有一处归一函数');
  assert.match(
    rust,
    /"native" \| "web"/,
    '归一函数只认 native / web 两个值',
  );
  assert.match(rust, /view_mode: String/, 'Settings 要带 view_mode 字段');
  assert.match(rust, /fn get_view_mode\(/, '要有读视图模式的 command');
  assert.match(rust, /fn set_view_mode\(/, '要有写视图模式的 command');
});

test('remote-embed 权限登记了视图模式命令（漏一个本地页 invoke 就失败）', () => {
  const perm = read('app/src-tauri/permissions/remote-embed.toml');
  assert.ok(perm.includes('"get_view_mode"'), '权限表缺 get_view_mode');
  assert.ok(perm.includes('"set_view_mode"'), '权限表缺 set_view_mode');
});

test('native_bridge 路由 shell.viewMode，读写同一份 Rust 权威并返回落地链接', () => {
  const bridge = read('app/src-tauri/src/native_bridge.rs');
  assert.match(bridge, /"shell\.viewMode"\s*=>\s*Some\(Method::ViewMode\)/, '要路由 shell.viewMode');
  assert.match(
    bridge,
    /Method::ViewMode[\s\S]{0,500}set_view_mode_inner/,
    '写模式要走 set_view_mode_inner，归一逻辑只有一份',
  );
  assert.match(
    bridge,
    /Method::ViewMode[\s\S]{0,600}app_link/,
    '要返回落地链接，SSOT 留在 Rust，Kotlin 不自己拼 URL',
  );
});

test('Kotlin Bootstrap 带 viewMode，从 settings 子对象解析', () => {
  const models = read('app/src-tauri/android/native/Models.kt');
  // 不能用 [^)]*：Bootstrap 的 servers 默认值 emptyList() 自带右括号，会把匹配截断。
  assert.match(models, /data class Bootstrap\([\s\S]{0,400}?viewMode: String/, 'Bootstrap 要带 viewMode 字段');
  assert.match(
    models,
    /Json\.str\(\s*Json\.obj\(\s*root,\s*"settings"[^)]*\),\s*"viewMode"/,
    'viewMode 在 settings 子对象里，不是 bootstrap 顶层',
  );
});

test('Kotlin 顶栏有模式按钮，经 shell.viewMode 读写并导航到 Rust 给的链接', () => {
  const top = read('app/src-tauri/android/native/TopBarView.kt');
  const shell = readNative('NativeShell.kt');
  assert.match(top, /meta[\s\S]{0,300}setOnClickListener \{ shell\.toggleViewMode\(\) \}/,
    '点右上角网络延时读数切换模式（不再有独立模式按钮）');
  assert.match(
    shell,
    /submit\(\s*"shell\.viewMode"/,
    '模式按钮要经 shell.viewMode 桥读写',
  );
  assert.match(
    shell,
    /evalScript\([\s\S]{0,200}location\.href/,
    '切模式要真导航 WebView：走与远程页设置按钮同一条 location.href 路径',
  );
  assert.match(
    shell,
    /"url"/,
    '导航目标用 Rust 返回的 url 字段，Kotlin 不自己拼',
  );
});

test('本地页启动时从 Rust 同步视图模式，并认 pocket_view=chat', () => {
  const main = read('app/src/main.js');
  assert.match(main, /invoke\(\s*['"]get_view_mode['"]\s*\)/, '启动要从 Rust 读权威模式');
  assert.match(main, /writeViewMode\(/, '读到后同步进本地页 localStorage');
  assert.match(
    main,
    /bootView === 'chat'|viewed === 'chat'|startView === 'chat'/,
    '启动要认 pocket_view=chat 并开原生聊天页',
  );
});

// ── MuMu 黑屏修复：切原生带会话定位、切网页直接回远程、兜底链 ──────────────

test('切原生落地链接带 pocket_server/pocket_session 定位', () => {
  const bridge = read('app/src-tauri/src/native_bridge.rs');
  const rust = read('app/src-tauri/src/lib.rs');
  assert.match(bridge, /field\(params,\s*"serverId"\)/, 'shell.viewMode 要收 serverId');
  assert.match(bridge, /field\(params,\s*"sessionId"\)/, 'shell.viewMode 要收 sessionId');
  assert.match(bridge, /app_chat_link/, '切原生落地链接走 app_chat_link，SSOT 留在 Rust');
  assert.match(rust, /fn app_chat_link/, 'app_chat_link 是拼聊天落地链接的唯一处');
  assert.match(rust, /pocket_server/, '落地链接要带机器定位，本地页才不开空态');
  assert.match(rust, /pocket_session/, '落地链接要带会话定位，本地页才不开空态');
});

test('Kotlin 切原生前 eval 远程页拿当前会话；切网页走常驻池回环页（不回缓存 URL）', () => {
  const shell = readNative('NativeShell.kt');
  assert.match(shell, /pocketCurrentSession/, 'eval 脚本要读远程页当前会话 id');
  assert.match(
    shell,
    /evalWithResult/,
    '要有带返回值的 eval 拿远程页读数',
  );
  // 切网页必须与常驻池合一：网页模式永远停在当前电脑的回环页，不再回切远程真实地址。
  const toggle = shell.slice(
    shell.indexOf('fun toggleViewMode()'),
    shell.indexOf('private fun writeViewMode'),
  );
  assert.doesNotMatch(
    toggle,
    /writeViewMode\(next,\s*"",\s*back\)/,
    '不能再把缓存的远程 URL 传给 writeViewMode 去 loadUrl',
  );
  assert.doesNotMatch(
    toggle,
    /cachedWebUrl/,
    '切网页不再读缓存的远程地址：网页模式永远停在当前电脑的回环页',
  );
  assert.match(shell, /openSession\(/, '切网页要借常驻入口回到当前会话的回环页');
});

test('writeViewMode 切网页时走 openResident，不再有 targetOverride 直连远程地址的旁路', () => {
  const shell = readNative('NativeShell.kt');
  const fn = shell.slice(
    shell.indexOf('private fun writeViewMode'),
    shell.indexOf('fun setLandscape'),
  );
  assert.ok(fn.length > 0, '要找到 writeViewMode 边界');
  assert.doesNotMatch(
    fn,
    /targetOverride/,
    '网页模式统一停回环口，writeViewMode 不该再有直接 loadUrl 远程地址的旁路',
  );
  assert.match(
    fn,
    /openResident\(/,
    '切网页写模式成功后要走 openResident 回当前机器的回环页',
  );
  assert.match(
    fn,
    /sid\.isNotEmpty\(\)/,
    '空会话 id 不能走 openResident：Rust 会当成新建会话造空条目，要退回会话屏',
  );
});

test('本地页原生启动：seedViewers 先补记、带 server/session 直接开聊天页、有兜底链', () => {
  const main = read('app/src/main.js');
  // seedViewers 必须在 chat 判定之前，否则刚补记的 lastSession 来不及被 lastViewed 看到。
  const seedAt = main.indexOf('seedViewers()');
  const chatAt = main.indexOf("startView === 'chat'");
  assert.ok(seedAt >= 0 && chatAt >= 0 && seedAt < chatAt, 'seedViewers 要早于 chat 启动判定');
  // 原生启动读落地参数 server/session，直接 openChatView，不走 connect 远程整页。
  assert.match(main, /\bget\(['"]pocket_server['"]\)/, 'chat 启动要读 pocket_server');
  assert.match(main, /\bget\(['"]pocket_session['"]\)/, 'chat 启动要读 pocket_session');
  assert.match(main, /function fallbackSession|const fallbackSession/, '要有一条 sessionsData 兜底链');
  assert.match(main, /sessionsData\.servers/, '兜底要扫会话快照里的机器');
  // 带 server/session 落地的原生路径不能触发 connect 远程整页：
  // bootParams 分支要用 startView/readViewMode 把原生 chat 排除掉。
  const gate = main.slice(main.indexOf('const bootServer'));
  const gated = gate.slice(0, gate.indexOf('{', gate.indexOf('if (bootServer')));
  assert.match(
    gated,
    /startView\s*===\s*['"]chat['"]|readViewMode\(\)\s*===\s*['"]native['"]/,
    '原生 chat 落地不能再走 connect 远程整页那条 bootParams 分支',
  );
});

test('原生 chat 判定前先拉取会话快照写进 sessionsData，兜底链才有数据可扫', () => {
  const main = read('app/src/main.js');
  // 网页模式下 WebView 停在远程页，用户点会话不会开本地抽屉；只有启动区主动拉一次
  // sessions_refresh 并写进 sessionsData，fallbackSession() 扫快照时才不会扑空。
  // 断言限定在 chat 判定之前的那段启动代码里，避免把抽屉里的那次拉取算进来。
  const chatAt = main.indexOf("startView === 'chat'");
  const boot = main.slice(0, chatAt);
  assert.match(
    boot,
    /invoke\(\s*['"]sessions_refresh['"]\s*\)[\s\S]{0,240}(?:sessionsData\s*=|applySessions\s*\()/,
    'chat 判定之前要拉 sessions_refresh 并把结果写回会话快照，否则原生页必然空态',
  );
  // 统一落点把「写回 sessionsData」与代次判定放在一处，兜底链扫的必须是这份快照。
  assert.match(
    main,
    /function applySessions\([\s\S]{0,200}sessionsData\s*=/,
    '会话快照应用函数必须写回 sessionsData，兜底链才有数据可扫',
  );
  // 没带落地参数时，兜底前必须等快照到位——用 await invoke 直接拿，或存成 promise 再 await 都算。
  assert.match(
    main,
    /await\s+(?:invoke\(\s*['"]sessions_refresh['"]\s*\)|sessionsSnapshot)/,
    '兜底分支要等会话快照到位再扫，否则 fallbackSession 扫的仍是初始空数组',
  );
});

test('单 WebView 下切回网页要回这台电脑的页，不是本地会话屏', () => {
  // 常驻池关掉以后，切网页不能落到 app_link("", "session")（本地会话列表），
  // 那等于把人踢出会话。必须走 openSession 回当前机器的中继页。
  const shell = readNative('NativeShell.kt');
  const fn = shell.slice(shell.indexOf('private fun writeViewMode('));
  assert.match(fn, /val backToMachine = mode == "web" && currentServerId\.isNotEmpty\(\)/,
    '要判「切网页且当前有机器」');
  assert.match(fn, /openSession\(currentServerId, sid\.ifEmpty \{ currentSessionId \}\)/,
    '回机器页走 openSession');
});
