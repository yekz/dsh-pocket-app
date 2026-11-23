import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readNative } from '../helpers/native-source.js';

const NATIVE_DIR = new URL('../../app/src-tauri/android/native/', import.meta.url);
const read = (name) => readFileSync(new URL(name, NATIVE_DIR), 'utf8');

test('四个二级面板的开关状态从 NativeShell 抽到 PanelController', () => {
  const shell = readNative('NativeShell.kt');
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
  const shell = readNative('NativeShell.kt');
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
  const shell = readNative('NativeShell.kt');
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
  const shell = readNative('NativeShell.kt');
  assert.ok(shell.includes('panels.handleBack()'), '返回键问 PanelController 先消费');
  // 视图状态收口后，会话/状态驱动的刷新收敛到 renderAllBars() 一处，
  // 由它统一转给 PanelController；旧的「每处各写一份 renderSettings」组合已删。
  // 断言集中入口 delegate 到设置页，外加其余直接调用点仍在（不被收口误删）。
  const bars = shell.match(/private fun renderAllBars\(\)[\s\S]*?\n  }/);
  assert.ok(bars && bars[0].includes('panels.renderSettings()'), '统一刷新入口转给设置页');
  assert.ok(
    (shell.match(/panels\.renderSettings\(\)/g) || []).length >= 3,
    '其余直接调用点仍经 PanelController 转给设置页',
  );
});
