// 统一刷新收口：NativeShell 只有一个 onViewState 回调，顶栏/会话抽屉/设置面板/浮窗计数都经它刷新。
// 底栏已移除，不再参与统一刷新。
// 行为由 Rust view_state.rs 单测穷举页面分类；这份守卫只锁 Kotlin 接线结构，
// 防止未来把「切模式/导航后刷哪几栏」再拆成各事件分支各写一份（曾经漏 renderTopBar）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const shell = readFileSync(
  new URL('../../app/src-tauri/android/native/NativeShell.kt', import.meta.url),
  'utf8',
);
const projection = readFileSync(
  new URL('../../app/src-tauri/android/native/ViewState.kt', import.meta.url),
  'utf8',
);

function bodyOf(sig, endMark) {
  const start = shell.indexOf(sig);
  assert.ok(start >= 0, `应能找到 ${sig}`);
  const end = shell.indexOf(endMark, start);
  return shell.slice(start, end > start ? end : start + 2600);
}

test('nav 载荷解析成单一 ViewState 投影', () => {
  assert.match(projection, /internal data class ViewState\(/, '要有 Kotlin 侧的 ViewState 投影');
  assert.match(projection, /val pageKind: String/, 'pageKind 由 Rust 下发，不从 url scheme 猜');
  assert.match(projection, /ViewState\.fromNav|fun fromNav/, '要从 nav 载荷解析 ViewState');
  assert.match(projection, /Json\.str\(o, "viewMode"/, 'viewMode 容错读取并归一');
});

test('只有一个 onViewState 统一回调', () => {
  const defs = shell.match(/private fun onViewState\(/g) || [];
  assert.equal(defs.length, 1, 'onViewState 只能定义一次，所有三栏刷新都订阅它');
});

test('onViewState 只投影状态，统一刷新由 nav ack 后的一次调度完成', () => {
  const cb = bodyOf('private fun onViewState(', 'private fun renderAllBars(');
  assert.doesNotMatch(cb, /renderAllBars\(\)/, 'onViewState 不再就地重画，避免一次切换渲染三遍');
  const sched = bodyOf('private val navRender = Runnable', 'private fun openResident(');
  assert.match(sched, /renderAllBars\(\)/, 'nav 渲染任务最终仍走统一刷新');
  assert.match(sched, /mainHandler\.post\(navRender\)/, '三处入口合并成一次主线程投递');

  const bars = bodyOf('private fun renderAllBars(', '\n  private fun ');
  assert.match(bars, /renderTopBar\(\)/, '统一刷新要包含顶栏');
  assert.doesNotMatch(bars, /footBar/, '底栏已移除，统一刷新不再包含它');
  assert.match(bars, /drawer\?\.render\(snapshot\)/, '统一刷新要包含会话抽屉');
  assert.match(bars, /panels\.renderSettings\(\)/, '统一刷新要包含设置面板');
  assert.match(bars, /requestSync\("live"/, '统一刷新要经同步入口补实时计数');
});

test('nav 事件解析 ViewState 后送进统一回调', () => {
  const body = bodyOf('private fun applyNav(', 'private fun applyOpenProgress(');
  assert.match(body, /ViewState\.fromNav/, 'applyNav 要从 nav 载荷解析权威 ViewState');
  assert.match(body, /onViewState\(/, 'applyNav 要把 ViewState 送进统一回调');
  const view = body.indexOf('onViewState(');
  const render = body.lastIndexOf('scheduleNavRender()');
  assert.ok(view >= 0 && render > view, 'nav ack 之后才调度那一次统一渲染');
});

test('会话事件不再散落手写栏刷新组合', () => {
  // 事件解析抽到 ShellEventRouter，壳按 ShellEvent 强类型分发。
  const start = shell.indexOf('is ShellEvent.Sessions -> {');
  assert.ok(start >= 0, '应能找到 Sessions 事件分支');
  const end = shell.indexOf('is ShellEvent.Artifacts', start);
  const body = shell.slice(start, end);
  assert.doesNotMatch(body, /panels\.renderSettings\(\)/, '会话事件的三栏刷新要走统一回调');
  assert.match(body, /renderAllBars\(\)/, '会话事件改为调用统一刷新');
});
