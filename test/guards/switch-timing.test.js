// 切会话阶段计时（先红）：每一跳都要留耗时读数，真机才能定位「顿在哪一段」。
// 没有读数时只能猜：是导航、目标落地、起流、历史取数还是 View 重建慢。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

const all = nativeSource();
const shell = readNative('NativeShell.kt');
const chat = readNative('NativeChatView.kt');

test('有独立的切会话计时器，按阶段打点', () => {
  assert.match(all, /object SwitchTiming/, '计时器要独立成对象，壳与聊天页共用一份起点');
  assert.match(all, /fun begin\(/, '切换开始要记起点');
  assert.match(all, /fun mark\(/, '每个阶段打点');
  assert.match(all, /\[switch\]/, '日志前缀统一，真机 grep [switch] 就能捞出整条链路');
});

test('切换从 openSessionInMode 开始计时', () => {
  assert.match(shell, /SwitchTiming\.begin\(sessionId\)/, '点会话那一刻记起点');
});

test('导航 / 起流 / 历史 / 首帧四个阶段各有打点', () => {
  assert.match(shell, /SwitchTiming\.mark\("nav-ack"\)/, 'openSession 回包打点');
  assert.match(chat, /SwitchTiming\.mark\("show"\)/, 'show 打点');
  assert.match(chat, /SwitchTiming\.mark\("connect"\)/, 'connect 起流打点');
  assert.match(chat, /SwitchTiming\.mark\("history"\)/, '历史回包打点');
  assert.match(chat, /SwitchTiming\.(mark|end)\("first-frame"\)/, '首帧打点，量到用户真正看到内容的时刻');
});
