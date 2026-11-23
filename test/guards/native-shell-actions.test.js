import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const NATIVE = 'app/src-tauri/android/native';
const VIEWS = [
  'AddServerDialog', 'CrashView', 'DrawerView', 'FootBarView', 'HeartbeatPanel',
  'LivePanelView', 'LogView', 'NotifySettingsView', 'ResidentWebViewPool', 'RightDrawerView',
  'SessionNoticeDialog', 'SettingsView', 'TopBarView', 'UpdateDialog',
];

test('ShellActions 窄接口存在，且声明了 View 用到的全部成员', () => {
  const iface = read(`${NATIVE}/ShellActions.kt`);
  assert.match(iface, /interface ShellActions/, '需要定义 ShellActions 窄接口');
  for (const m of ['flash', 'saveServer', 'deleteServer', 'openDrawer', 'closeDrawer', 'servers', 'statuses', 'bootstrap']) {
    assert.match(iface, new RegExp('\\b' + m + '\\b'), `ShellActions 缺少 ${m}`);
  }
});

test('14 个 View 都依赖 ShellActions，不再持有整个 NativeShell', () => {
  for (const name of VIEWS) {
    const src = read(`${NATIVE}/${name}.kt`);
    assert.match(src, /shell:\s*ShellActions/, `${name} 的构造参数应为 ShellActions`);
    assert.doesNotMatch(src, /shell:\s*NativeShell/, `${name} 仍持有整个 NativeShell`);
  }
});

test('NativeShell 实现 ShellActions，PanelController 也接收窄接口', () => {
  const shell = nativeSource();
  assert.match(shell, /class NativeShell[^:]*:[^{]*ShellActions/, 'NativeShell 要实现 ShellActions');
  const panel = read(`${NATIVE}/PanelController.kt`);
  assert.match(panel, /fun attach\(shell:\s*ShellActions\)/, 'PanelController.attach 应接收 ShellActions');
});
