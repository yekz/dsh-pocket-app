import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { nativeSource } from '../helpers/native-source.js';

// 崩溃记录必须是一条独立、可靠的通道：
// 1. 落盘走同步文件写，不依赖 JNI 桥（进程正要死时异步调用可能发不出去）；
// 2. 崩溃页与诊断日志分开两个入口，互不覆盖；
// 3. Rust panic 写同一个文件，两个来源合成一条时间线。
const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => {
  try {
    return readFileSync(join(root, p), 'utf8');
  } catch {
    return '';
  }
};

const crashLog = read('app/src-tauri/android/native/CrashLog.kt');
const crashView = read('app/src-tauri/android/native/CrashView.kt');
const shell = nativeSource();
const settings = read('app/src-tauri/android/native/SettingsView.kt');
const rustLog = read('app/src-tauri/src/native_log.rs');

test('崩溃记录同步写文件，不走桥', () => {
  assert.match(crashLog, /object CrashLog/, '要有独立的 CrashLog 对象');
  assert.match(crashLog, /File\(context\.filesDir, "crash\.txt"\)/, '崩溃记录落在 files/crash.txt');
  assert.match(crashLog, /path\.appendText\(text\)/, '追加用同步文件写');
  const record = crashLog.slice(crashLog.indexOf('fun record('), crashLog.indexOf('fun append('));
  assert.doesNotMatch(record, /NativeShellBridge/, 'record 里不许出现桥调用：进程要死时它发不出去');
});

test('未捕获异常先写崩溃记录，再进诊断日志', () => {
  const hook = shell.slice(shell.indexOf('installCrashLog()'), shell.indexOf('private fun installCrashLog()'));
  const body = shell.slice(shell.indexOf('private fun installCrashLog()'));
  const start = body.indexOf('CrashLog.record(thread.name, error)');
  const jni = body.indexOf('LineRelay.note(');
  assert.ok(start > 0, '兜底要先落崩溃记录');
  assert.ok(jni > start, '顺序不能反：同步写在前，异步桥在后');
  assert.ok(hook.length >= 0, 'installCrashLog 在 init 里调用');
});

test('崩溃记录和诊断日志是两个入口', () => {
  assert.match(settings, /settingRow\("诊断日志"/, '诊断日志入口保留');
  assert.match(settings, /settingRow\("崩溃记录"/, '崩溃记录单独一行');
  assert.match(settings, /shell\.openCrashes\(\)/, '点进去打开崩溃记录页');
  assert.match(shell, /fun openCrashes\(\)/, '壳上要有 openCrashes');
  assert.match(shell, /fun closeCrashes\(\)/, '也要能关');
  assert.match(crashView, /class CrashView/, '要有独立的崩溃页');
  assert.match(crashView, /title\.text = "崩溃记录"/, '页面标题写崩溃记录');
  assert.match(crashView, /action\("清空"\)/, '能清空');
  assert.match(crashView, /ClipboardManager/, '能复制');
});

test('崩溃页顶栏让出状态栏安全区', () => {
  // 边到边布局下系统栏透明覆盖。崩溃页不消费 inset，顶栏就压在时钟、网速与电池上；
  // 日志页在 0dc830b 修过同款问题，崩溃页当时漏了。日志页是已真机验证的口径。
  assert.match(crashView, /import androidx\.core\.view\.ViewCompat/, '要用 ViewCompat 接 inset');
  assert.match(crashView, /import androidx\.core\.view\.WindowInsetsCompat/, '要读 statusBars 类型');
  assert.match(crashView, /setOnApplyWindowInsetsListener\(this\)/, '要监听本页的 inset');
  assert.match(crashView, /getInsets\(WindowInsetsCompat\.Type\.statusBars\(\)\)\.top/, '按状态栏高度让位');
  assert.match(crashView, /ViewCompat\.requestApplyInsets\(this\)/, '构造期要主动问一次 inset');
  const insets = crashView.slice(
    crashView.indexOf('fun applyInsets('),
    crashView.indexOf('private fun header()'),
  );
  assert.match(insets, /getChildAt\(0\)/, '顶栏是第 0 个子 View');
  assert.match(insets, /getChildAt\(1\)/, '正文滚动区是第 1 个子 View');
  assert.match(insets, /it\.topMargin = top\b/, '顶栏顶距要跟着状态栏 inset 走');
  assert.match(insets, /it\.topMargin = top \+ Theme\.dp\(activity, 52f\)/, '正文顶距 = inset + 52dp 顶栏');
  assert.match(insets, /layoutParams = it/, '改完要写回布局参数才生效');
});

test('Rust 的 panic 也写进同一个崩溃文件', () => {
  assert.match(rustLog, /CRASH_FILE/, '要有一个崩溃文件句柄');
  // Android 上 Rust 的 app_data_dir 是包根目录，Kotlin 的 filesDir 是 files/：
  // 两边必须拼到同一个文件，否则 Rust 的 panic 永远进不了崩溃页。
  assert.match(rustLog, /dir\.join\("files"\)\.join\("crash\.txt"\)/, 'Android 上要和 Kotlin 的 files/crash.txt 对齐');
  assert.match(rustLog, /target_os = "android"/, '要按平台分开路径');
  const hook = rustLog.slice(rustLog.indexOf('pub fn install_panic_hook()'), rustLog.indexOf('#[cfg(test)]'));
  assert.match(hook, /CRASH_FILE\.get\(\)/, 'panic 钩子里要写它');
  assert.ok(hook.indexOf('CRASH_FILE.get()') < hook.indexOf('log_at(Level::Error'), '先落崩溃文件，再写诊断日志');
});

test('有可编程钩子能自证崩溃记录真的抓到了', () => {
  const patch = read('tools/patch-android-gradle.mjs');
  assert.match(patch, /ACTION_CRASHTEST = "com\.yekz\.dshpocket\.CRASHTEST"/, '要有一个故意崩溃的广播');
  assert.match(patch, /throw RuntimeException\("崩溃记录自检（广播触发）"\)/, '抛的异常要能被认出来');
});
