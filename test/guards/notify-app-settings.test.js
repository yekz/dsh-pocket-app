// 通知设置的两条链路守卫。
//
// 链路 A（网页设置页，仍保留）：插件在快照 host 下发 notifyKinds → Rust 快照带出
//   notifyKinds + notify.setKind 桥 → Kotlin Models 解析。client/index.jsx 通过 WS RPC
//   写回电脑插件，与本文件下面几条断言对应。
//
// 链路 B（原生 App「通知与权限」二级页，0.3.113 起）：通知改成 App 级偏好，
//   和绑定的电脑无关。旧版 SettingsView 点开关走 shell.notifySet → 远端
//   /dsh-pocket/notify.setEnabled?token=PIN，App 的 token 过不了那道栅栏，
//   断网或切机器时报「内网线路回了 401」。现在开关存 SharedPreferences，
//   系统状态只读 + 跳系统页，NotifyBridge.post 按本地偏好过滤。
//
// 任何一层漏掉，真机表现都是「点了没反应」或「报 401」，且各层单测各自都绿——
// 用源码断言把这两条跨语言链路钉死。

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

test('通知偏好落在 App 本地：NotifyPrefs 用独立 SharedPreferences 存总开关与 5 类', () => {
  const prefs = read('app/src-tauri/android/native/NotifyPrefs.kt');
  assert.match(prefs, /PREFS_NAME\s*=\s*"dsh_notify"/, '用独立的 prefs 文件，不碰 dsh_pocket');
  assert.match(prefs, /getSharedPreferences\(PREFS_NAME/, '读写同一个 prefs 文件');
  for (const kind of KINDS) {
    assert.match(prefs, new RegExp(`"${kind}"`), `NotifyPrefs 要声明 ${kind} 类型`);
  }
  assert.match(prefs, /fun shouldPost/, '要有弹通知前的统一判据');
  assert.match(prefs, /fun enabled/, '要有 App 级总开关');
});

test('设置页删掉桥诊断区与远端通知写入，通知行进二级页', () => {
  const view = read('app/src-tauri/android/native/SettingsView.kt');
  assert.doesNotMatch(view, /renderDiag|diagBox|recentCalls/, '桥诊断区已移除（用户要求去掉日志输出）');
  assert.doesNotMatch(view, /shell\.notifySet(Kind)?\(/, '不再写远端电脑插件的通知设置（401 来源）');
  assert.match(view, /通知与权限/, '原「任务通知」行改成通知与权限入口');
  assert.match(view, /shell\.openNotifySettings\(\)/, '点击进二级页');
  assert.match(view, /NotifyPrefs\.enabled/, '右侧状态读 App 本地偏好，不再读在线电脑');
  // 保留「诊断日志」行（打开 LogView），别和诊断区一起删掉。
  assert.match(view, /诊断日志/, '保留诊断日志入口');
  assert.match(view, /shell\.openLog\(\)/, '诊断日志仍能打开 LogView');
});

test('二级页 NotifySettingsView 打通系统权限状态与跳转', () => {
  const page = read('app/src-tauri/android/native/NotifySettingsView.kt');
  assert.match(page, /通知与权限/, '页面标题');
  for (const [label, pattern] of [
    ['通知', /NotifyStatus\.notificationsEnabled/],
    ['通知类别', /NotifyStatus\.channels/],
    ['省电策略', /NotifyStatus\.batteryUnrestricted/],
    ['后台限制', /NotifyStatus\.backgroundRestricted/],
  ]) {
    assert.match(page, pattern, `二级页要读真实的${label}状态`);
  }
  for (const [jump, pattern] of [
    ['应用通知设置', /NotifyStatus\.openAppNotifications/],
    ['渠道设置', /NotifyStatus\.openChannel/],
    ['省电策略', /NotifyStatus\.openBatteryOptimization/],
    ['应用详情', /NotifyStatus\.openAppDetails/],
  ]) {
    assert.match(page, pattern, `二级页要能跳${jump}`);
  }
  for (const kind of KINDS) {
    assert.match(page, new RegExp(`"${kind}"`), `二级页要渲染 ${kind} 类别开关`);
  }
  assert.match(page, /NotifyPrefs\.setKindEnabled/, '点类别开关写 App 本地偏好');
});

test('NotifyStatus 只读真值，不缓存不假装改成功', () => {
  const status = read('app/src-tauri/android/native/NotifyStatus.kt');
  assert.match(status, /areNotificationsEnabled\(\)/, '读系统通知总开关');
  assert.match(status, /getNotificationChannel/, '读渠道真实重要度');
  assert.match(status, /isIgnoringBatteryOptimizations/, '读省电策略是否无限制');
  assert.match(status, /isBackgroundRestricted/, '读系统后台限制');
  assert.match(status, /ACTION_APP_NOTIFICATION_SETTINGS/, '跳系统应用通知页');
  assert.match(status, /ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS/, '跳省电策略页');
  assert.match(status, /REQUEST_IGNORE_BATTERY_OPTIMIZATIONS|requestIgnoreBatteryOptimizations/, '清单要有省电策略权限');
});

test('NativeShell 挂载二级页并处理返回键', () => {
  const shell = read('app/src-tauri/android/native/NativeShell.kt');
  const panel = read('app/src-tauri/android/native/PanelController.kt');
  assert.match(panel, /NotifySettingsView\(activity, shell\)/, 'PanelController 挂载时创建二级页');
  // 打开入口先收底栏浮窗：浮窗压着正文，不退的话关掉通知页时会突然露出来。
  assert.match(
    shell,
    /override fun openNotifySettings\(\) \{\s*closeLivePanel\(\)\s*panels\.openNotifySettings\(\)/,
    '有打开入口',
  );
  assert.match(shell, /fun closeNotifySettings\(\) = panels\.closeNotifySettings\(\)/, '有关闭入口');
  assert.match(panel, /if \(notifyOpen\)[\s\S]*closeNotifySettings\(\)/, '返回键先消费二级页');
});

test('通知桥按 App 本地偏好过滤，不再无条件投递', () => {
  const patch = read('tools/patch-android-gradle.mjs');
  assert.match(patch, /import com\.yekz\.dshpocket\.native\.NotifyPrefs/, 'MainActivity 模板导入 NotifyPrefs');
  assert.match(patch, /NotifyPrefs\.shouldPost\(this@MainActivity, kind\)/, 'post 前先看 App 本地开关');
  const manifest = read('tools/manifest-permissions.mjs');
  assert.match(manifest, /REQUEST_IGNORE_BATTERY_OPTIMIZATIONS/, '清单权限表补省电策略跳转权限');
});
