import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('提醒去重记到磁盘，冷启动不再重放同一条「跑完了」', () => {
  // 现象：每次重启 App 都会弹一次「有条会话跑完了」，点忽略也没用——
  // announced 只存内存，重启就清空；第一份快照又可能分批到（两台电脑），
  // 第二批里那些早跑完的会话被当成新事件。记到磁盘之后同一条签名只叫一次。
  const shell = readFileSync(new URL('../../app/src-tauri/android/native/SessionLedger.kt', import.meta.url), 'utf8');
  assert.match(shell, /private val announcedPrefs\b/, '要有落盘的去重表');
  // 读回来放在第一份快照那一步：init 里这些属性还没初始化，Kotlin 会报「must be initialized」。
  const prime = shell.slice(shell.indexOf('internal fun primeAlerts('));
  assert.match(prime.slice(0, 300), /ensureAnnouncedLoaded\(\)/, '第一份快照前把落盘的去重表读回来');
});
