import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// 异常退出检测的守卫。Kotlin 不进 node:test 编译，这里照 crash-log.test.js 的
// 做法把源码当文本断言，把「忘了接哪一处」的漂移拦在提交前。
//  1. ExitTracker 用运行标记区分正常/异常退出；
//  2. MainActivity 的模板与 gen 实体都必须接上三个生命周期钩子；
//  3. 崩溃页显示提示与时间线。
const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => {
  try {
    return readFileSync(join(root, p), 'utf8');
  } catch {
    return '';
  }
};

const tracker = read('app/src-tauri/android/native/ExitTracker.kt');
const patch = read('tools/patch-android-gradle.mjs');
const activity = read('app/src-tauri/gen/android/app/src/main/java/com/yekz/dshpocket/MainActivity.kt');
const crashView = read('app/src-tauri/android/native/CrashView.kt');

test('ExitTracker 用运行标记区分正常与异常退出', () => {
  assert.match(tracker, /object ExitTracker/, '要有独立对象');
  assert.match(tracker, /KEY_RUN_STATE/, '要有运行标记 key');
  assert.match(tracker, /STATE_RUNNING/, '要写运行中状态');
  assert.match(tracker, /STATE_NORMAL/, '要写正常状态');
  assert.match(tracker, /previous == STATE_RUNNING/, '残留运行中才判异常');
  assert.match(tracker, /checkedThisProcess/, '一次进程只判一次，重建不误判');
  assert.match(tracker, /TIMELINE_LIMIT = 20/, '时间线要有上限');
});

test('MainActivity 的模板与实体都接上退出追踪的三个钩子', () => {
  for (const [name, src] of [
    ['patch 模板', patch],
    ['gen 实体', activity],
  ]) {
    assert.match(src, /import com\.yekz\.dshpocket\.native\.ExitTracker/, `${name} 要 import ExitTracker`);
    assert.match(src, /ExitTracker\.init\(applicationContext\)/, `${name} 要在 onCreate 初始化`);
    assert.match(src, /ExitTracker\.markBackground\(\)/, `${name} 要在 onPause 记最后活跃`);
    assert.match(src, /if \(isFinishing\) ExitTracker\.markNormalExit\(\)/, `${name} 只在真正退出时记正常`);
  }
});

test('崩溃页显示上次异常退出提示与退出时间线', () => {
  assert.match(crashView, /ExitTracker\.lastAbnormalInfo\(\)/, '要读上次异常退出');
  assert.match(crashView, /上次异常退出/, '要有异常退出提示文案');
  assert.match(crashView, /ExitTracker\.timeline\(\)/, '要读退出时间线');
  assert.match(crashView, /退出时间线/, '要有时间线标题');
});

test('ExitTracker.kt 在入库的原生源目录，会被 patch 拷进 gen', () => {
  assert.ok(tracker.length > 0, 'app/src-tauri/android/native/ExitTracker.kt 必须入库');
  assert.match(patch, /nativeSrcDir/, 'patch 脚本要把 native 源目录拷进 gen');
});
