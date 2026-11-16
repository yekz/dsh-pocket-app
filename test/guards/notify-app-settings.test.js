// App 原生设置页的「逐类型通知开关」接线守卫。
//
// 背景：5 个逐类型开关（ask/plan/approval/done/error）最初只做进了网页设置页
// client/index.jsx，原生 App 设置页 SettingsView.kt 只有「任务通知」一个总开关。
// 要让用户在 App 里也能看到并修改，必须打通四层：
//   插件在快照 host 下发 notifyKinds → Rust 快照带出 notifyKinds + 新增 notify.setKind 桥
//   → Kotlin Models 解析 → NativeShell 写回 → SettingsView 画 5 行开关。
// 任何一层漏掉，真机表现都是「设置页里看不到，或点了没反应」，且各层单测各自都绿——
// 所以用源码断言把这条跨语言链路钉死。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

const KINDS = ['ask', 'plan', 'approval', 'done', 'error'];

test('插件 hostInfo 把 notifyKinds 下发到会话快照', () => {
  const sessions = read('lib/sessions.mjs');
  assert.match(sessions, /notifyKinds\(NOTIFY_KINDS\)/, 'hostInfo 要下发全量逐类型开关');
  assert.match(
    sessions,
    /import \{[^}]*NOTIFY_KINDS[^}]*\} from '\.\/notify\.mjs'/,
    'NOTIFY_KINDS 必须从 notify.mjs 导入，不在 sessions 里再抄一份（SSOT）',
  );
});

test('Rust 桥：notifySetKind 有路由、有分发，并转发到 notify_set_kind_inner', () => {
  const bridge = read('app/src-tauri/src/native_bridge.rs');
  assert.match(bridge, /NotifySetKind/, 'Method 枚举要有 NotifySetKind');
  assert.match(bridge, /"shell\.notifySetKind"\s*=>\s*Some\(Method::NotifySetKind\)/, 'route 要认 shell.notifySetKind');
  assert.match(bridge, /crate::notify_set_kind_inner\(/, '分发要调用 notify_set_kind_inner');
  // Kotlin 侧必须真的调这个桥方法，否则上面全成了死代码。
  const shell = read('app/src-tauri/android/native/NativeShell.kt');
  assert.match(shell, /submit\("shell\.notifySetKind"/, 'NativeShell 要调 shell.notifySetKind');
});

test('Rust 命令：notify_set_kind 走 notify.setKind 端点并注册到 handler', () => {
  const rust = read('app/src-tauri/src/lib.rs');
  assert.match(rust, /fn notify_set_kind\(/, '要有 notify_set_kind command');
  assert.match(rust, /fn notify_set_kind_inner\(/, '要有 notify_set_kind_inner 实体');
  assert.match(rust, /notify\.setKind/, '写回端点必须是 notify.setKind');
  const handler = rust.slice(rust.indexOf('generate_handler!'));
  assert.match(handler, /notify_set_kind/, 'notify_set_kind 要注册进 invoke_handler（页面侧也要能用）');
});

test('Rust 快照：每台机器带出 host.notifyKinds，原生设置页才能回显', () => {
  const rust = read('app/src-tauri/src/lib.rs');
  assert.match(rust, /host\.get\("notifyKinds"\)/, 'session_entry_json 要读 host.notifyKinds');
  assert.match(rust, /entry\["notifyKinds"\]/, 'session_entry_json 要把 notifyKinds 写进机器条目');
});

test('Kotlin 模型：ServerSessions 解析 notifyKinds', () => {
  const models = read('app/src-tauri/android/native/Models.kt');
  assert.match(models, /val notifyKinds: Map<String, Boolean>/, 'ServerSessions 要有 notifyKinds 字段');
  assert.match(models, /Json\.obj\(o, "notifyKinds"\)/, 'parseSessions 要解析 notifyKinds');
});

test('Kotlin 设置页：渲染 5 行逐类型开关并调用 notifySetKind', () => {
  const view = read('app/src-tauri/android/native/SettingsView.kt');
  for (const kind of KINDS) {
    assert.match(
      view,
      new RegExp(`"${kind}"`),
      `设置页要出现 ${kind} 类型（标签或 kind 键）`,
    );
  }
  assert.match(view, /shell\.notifySetKind\(/, '点击逐类型开关要调 notifySetKind 写回插件');
  assert.match(view, /notifyKindsRef|notifyKindRows|逐类型|按事件/, '设置页要有逐类型开关的可见区块');
});
