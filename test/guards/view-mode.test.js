import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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
  const shell = read('app/src-tauri/android/native/NativeShell.kt');
  assert.match(top, /modeBtn/, '原生顶栏要有模式按钮');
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
