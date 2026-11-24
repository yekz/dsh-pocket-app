// 结构守卫：原生抽屉归档按钮的跨端接线不能被后续合并静默拆掉。
// 这个能力横跨 client 全局方法 -> Kotlin 桥 -> 常驻 WebView 注入 -> 抽屉行图标，
// 单侧改动各自都过编译，但断一处就表现为「长按没图标 / 点了没反应」，故用源码断言钉住。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('client 产物暴露归档全局方法并调用 uiWorkspace.archiveSession', () => {
  const built = read('client/client.js');
  assert.ok(built.includes('__dshPocketArchiveSession'), 'client 产物必须包含归档全局方法');
  assert.ok(built.includes('archiveSession('), '归档全局方法必须调用 uiWorkspace.archiveSession');
});

test('Kotlin 壳声明并实现归档桥，且按 serverId 走常驻 WebView 注入', () => {
  const iface = read('app/src-tauri/android/native/ShellActions.kt');
  assert.ok(iface.includes('fun archiveSession(serverId: String, sessionId: String)'), 'ShellActions 必须声明归档桥');
  const shell = nativeSource();
  assert.ok(shell.includes('override fun archiveSession('), 'NativeShell 必须实现归档桥');
  assert.ok(shell.includes('NativeShellBridge.submit("shell.archive", params)'),
    '原生模式没有 DSH 页面钩子，归档必须经插件端点而不是注入 JS');
  assert.doesNotMatch(shell, /globalThis\.__dshPocketArchiveSession/, '壳里不再注入页面钩子');
});

test('Glyphs 提供归档图标', () => {
  const glyphs = read('app/src-tauri/android/native/Glyphs.kt');
  assert.ok(glyphs.includes('class Archive('), 'Glyphs 必须有归档图标类');
});

test('会话行归档按钮：running 不创建，长按显示，轻点仍打开会话', () => {
  const view = read('app/src-tauri/android/native/DrawerView.kt');
  const createAt = view.indexOf('Glyphs.Archive');
  assert.ok(createAt > -1, '会话行必须创建归档图标');
  const runningGuardAt = view.lastIndexOf('if (!session.running)', createAt);
  assert.ok(runningGuardAt > -1 && createAt - runningGuardAt < 400, '归档图标只在非 running 会话创建');
  assert.ok(view.includes('setOnLongClickListener'), '会话行必须有长按监听');
  assert.ok(view.includes('archiveIcon.visibility = View.VISIBLE'), '长按必须显示归档图标');
  assert.ok(view.includes('shell.archiveSession(serverId, session.id)'), '点图标必须调归档桥');
  assert.ok(
    /shell\.closeDrawer\(\)\s*\n\s*shell\.openSessionInMode\(serverId, session\.id\)/.test(view),
    '整行轻点仍须打开会话',
  );
});
