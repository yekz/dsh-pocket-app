// 同步管理方接线守卫：lib 侧七类事件统一排队；壳侧一个协调器合并刷新。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8');

test('lib 侧一处事件分投改走统一总线', () => {
  const index = read('lib/index.js');
  assert.match(index, /import \{ createSyncBus \} from '\.\/sync-bus\.mjs'/, '总线模块只有一处导入');
  assert.match(index, /createSyncBus\(\{/, 'apply 创建统一同步管理方');
  assert.match(index, /syncBus\.request\(\{ kind: 'sessions'/, '会话事件进总线');
  assert.match(index, /syncBus\.request\(\{ kind: 'artifacts'/, '产物事件进总线');
  assert.match(index, /syncBus\.request\(\{ kind: 'live'/, '任务树与子代理事件进总线');
  assert.match(index, /disposers\.push\(\(\) => syncBus\?\.stop/, '卸载时停掉队列');
});

test('壳侧一个同步协调器合并刷新，用户动作 immediate', () => {
  const shell = read('app/src-tauri/android/native/NativeShell.kt');
  assert.match(shell, /fun requestSync\(kind: String, scope: String = "", immediate: Boolean = false\)/, '壳要有统一入口');
  assert.match(shell, /syncFlush = Runnable/, '刷新合并成一拍');
  const drawer = shell.slice(shell.indexOf('override fun openDrawer('), shell.indexOf('override fun openDrawer(') + 900);
  assert.match(drawer, /requestSync\("sessions"/, '展开抽屉立即拉会话');
});
