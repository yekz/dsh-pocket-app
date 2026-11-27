// B3：返回键按 View 的实际层级逐层收，崩溃页与进度层不能漏。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

test('四个二级面板都在返回键链里', () => {
  const src = readNative('PanelController.kt');
  const body = src.slice(src.indexOf('fun handleBack()'));
  for (const flag of ['notifyOpen', 'crashOpen', 'logOpen', 'settingsOpen']) {
    assert.match(body, new RegExp(flag), `${flag} 必须在返回链里`);
  }
});

test('进度层进返回链且排在聊天页之前', () => {
  const src = readNative('NativeShell.kt');
  const body = src.slice(src.indexOf('fun handleBack()'), src.indexOf('fun handleBack()') + 1400);
  assert.match(body, /openProgress/, 'openProgress 要能被返回键关掉');
  const progressAt = body.indexOf('openProgress');
  const chatAt = body.indexOf('chatView?.open');
  assert.ok(progressAt < chatAt, '进度层在聊天页之上，返回键要先关它');
});

test('返回链顺序与注释一致', () => {
  const src = readNative('PanelController.kt');
  const body = src.slice(src.indexOf('fun handleBack()'));
  const crashAt = body.indexOf('crashOpen');
  const logAt = body.indexOf('logOpen');
  const settingsAt = body.indexOf('settingsOpen');
  assert.ok(crashAt < logAt && logAt < settingsAt, '崩溃页 > 日志页 > 设置页');
});
