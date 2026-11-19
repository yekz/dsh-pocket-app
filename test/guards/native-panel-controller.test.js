import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const NATIVE_DIR = new URL('../../app/src-tauri/android/native/', import.meta.url);
const read = (name) => readFileSync(new URL(name, NATIVE_DIR), 'utf8');

test('四个二级面板的开关状态从 NativeShell 抽到 PanelController', () => {
  const shell = read('NativeShell.kt');
  const ctl = read('PanelController.kt');
  const flags = ['settingsOpen', 'logOpen', 'crashOpen', 'notifyOpen'];
  for (const flag of flags) {
    assert.ok(
      !shell.includes(`private var ${flag}`),
      `NativeShell 不再自持 ${flag}`,
    );
    assert.ok(
      ctl.includes(`private var ${flag} = false`),
      `PanelController 负责 ${flag}`,
    );
  }
});

test('NativeShell 只保留四族面板的转发方法', () => {
  const shell = read('NativeShell.kt');
  const pairs = [
    ['openSettings', 'openSettings'],
    ['closeSettings', 'closeSettings'],
    ['isSettingsOpen', 'isSettingsOpen'],
    ['openLog', 'openLog'],
    ['closeLog', 'closeLog'],
    ['isLogOpen', 'isLogOpen'],
    ['openCrashes', 'openCrashes'],
    ['closeCrashes', 'closeCrashes'],
    ['isCrashOpen', 'isCrashOpen'],
    ['openNotifySettings', 'openNotifySettings'],
    ['closeNotifySettings', 'closeNotifySettings'],
    ['isNotifyOpen', 'isNotifyOpen'],
  ];
  for (const [method, delegate] of pairs) {
    assert.ok(
      shell.includes(`panels.${delegate}`),
      `${method} 转发给 PanelController`,
    );
  }
});

test('mount 由 PanelController 按层级挂载四个面板', () => {
  const shell = read('NativeShell.kt');
  const ctl = read('PanelController.kt');
  assert.ok(shell.includes('panels.attach('), 'mount 调 panels.attach');
  for (const view of ['SettingsView', 'LogView', 'CrashView', 'NotifySettingsView']) {
    assert.ok(ctl.includes(view), `PanelController 挂载 ${view}`);
  }
  assert.ok(
    (ctl.match(/it\.visibility = View\.GONE/g) || []).length >= 4,
    '四个面板初始都不可见',
  );
});

test('返回键与数据刷新统一走 PanelController', () => {
  const shell = read('NativeShell.kt');
  assert.ok(shell.includes('panels.handleBack()'), '返回键问 PanelController 先消费');
  assert.ok(
    (shell.match(/panels\.renderSettings\(\)/g) || []).length >= 5,
    '各处数据刷新经 PanelController 转给设置页',
  );
});
