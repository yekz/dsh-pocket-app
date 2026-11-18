import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/**
 * 旧 Android WebView 缺 AbortSignal.throwIfAborted（Chrome 95，Chrome 112+ 才有）。
 * DSH 的打开会话/工作区都走 workspaceNavigation.replaceMain()，第一行就调它，
 * 缺这个 API 时点击直接抛 TypeError → 会话打不开、工作区卡在「正在加载工作区」。
 *
 * 代理侧 lib/proxy.mjs 已注入，但要重启 DSH 才生效。手机侧再兜一道：
 * APK 更新即生效，不依赖电脑端代理版本。注入必须幂等、必须在页面加载后周期性补。
 */

const root = new URL('../../', import.meta.url);
const shell = readFileSync(new URL('app/src-tauri/android/native/NativeShell.kt', root), 'utf8');

test('手机侧注入 throwIfAborted polyfill，且带诊断日志', () => {
  // 幂等补丁本体：只在原型没有这个方法时安装。
  assert.match(shell, /throwIfAborted/, '必须含 throwIfAborted 补丁字符串');
  assert.match(shell, /AbortSignal\.prototype\.throwIfAborted/, '要判原型上有无此方法');
  // 周期性注入点：livePoller 每 3 秒补一次，覆盖换页/重载后的新文档。
  assert.match(shell, /private val livePoller/, '要有周期轮询');
  // 注入动作要挂在轮询里（判断在轮询的函数体内）。
  const at = shell.indexOf('private val livePoller');
  const body = shell.slice(at, at + 900);
  assert.match(body, /ensureWebPolyfills\(/, '轮询里要补注入');
  assert.match(shell, /private fun ensureWebPolyfills\(/, '要有独立的注入函数');
});

test('注入用 evalWithResult（拿读数确认命中，出错有超时兜底）', () => {
  const at = shell.indexOf('private fun ensureWebPolyfills(');
  assert.ok(at > 0, '找不到 ensureWebPolyfills');
  const body = shell.slice(at, at + 700);
  assert.match(body, /evalWithResult\(/, '注入走 evalWithResult，带回读数且有 1.5s 超时兜底');
});

test('注入函数带一次性 logcat 诊断，便于确认是否命中', () => {
  const at = shell.indexOf('private fun ensureWebPolyfills(');
  const body = shell.slice(at, at + 900);
  assert.match(body, /android\.util\.Log\.d\(/, '要有 logcat 读数');
});
