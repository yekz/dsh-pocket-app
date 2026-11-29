// S4 先红守卫：一次切会话只刷一次栏。
// 三处入口（openSessionInMode 首段、非驻留回包、onViewState→renderAllBars）不得各自重画，
// 统一投递到 nav ack 之后的一次 renderAllBars；refreshLive 在途门保持原样。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

const shell = readNative('NativeShell.kt');
const drawer = readNative('DrawerView.kt');

function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `找不到函数：${signature}`);
  const open = source.indexOf('{', start + signature.length - 1);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error(`函数没有闭合：${signature}`);
}

const renders = /renderTopBar\(\)|drawer\?\.render\(snapshot\)|refreshLive\(\)|applyHostCredits\(\)|syncFootChrome\(\)|renderAllBars\(\)/;

test('openSessionInMode 原生分支只落身份，不再就地重画栏位', () => {
  const body = bodyOf(shell, 'override fun openSessionInMode(');
  const native = body.slice(body.indexOf('bootstrap.viewMode == "native"'));
  assert.doesNotMatch(native, renders, '原生分支的渲染要交给 nav ack 后的统一一次');
});

test('非驻留 openSession 回包只记身份，不再就地重画栏位', () => {
  const body = bodyOf(shell, 'fun openSession(serverId: String, sessionId: String) {');
  assert.doesNotMatch(body, renders, '回包路径的重画要交给 nav ack 后的统一一次');
});

test('onViewState 只投影 viewMode，渲染由 applyNav 在 nav ack 后调度一次', () => {
  const vs = bodyOf(shell, 'private fun onViewState(');
  assert.doesNotMatch(vs, /renderAllBars\(\)|renderTopBar\(\)|refreshLive\(\)/, 'onViewState 不再各自重画');
  const nav = bodyOf(shell, 'private fun applyNav(');
  const ack = nav.indexOf('shell.navAck');
  const schedule = nav.indexOf('scheduleNavRender()');
  assert.ok(ack > -1 && schedule > ack, 'navAck 提交之后才调度统一渲染');
});

test('统一渲染是主线程合并的单次 Runnable，refreshLive 在途门没被绕开', () => {
  assert.match(nativeSource(), /pendingNavRender/, '要有在途标记，多次投递合并成一次');
  const runnable = bodyOf(shell, 'private val navRender = Runnable');
  assert.match(runnable, /renderAllBars\(\)/, '合并目的地是 renderAllBars');
  assert.match(bodyOf(shell, 'private fun renderAllBars()'), /requestSync\("live"/, '实时计数经统一同步入口，不在栏位合并里另拉一次');
});

test('抽屉对同一快照对象且壳状态未变时跳过重画', () => {
  const body = bodyOf(drawer, 'fun render(snapshot: SessionSnapshot)');
  assert.match(body, /snapshot === lastSnapshot/, '同一快照对象要有身份快路径');
  assert.match(
    body,
    /shell\.currentSessionId/,
    '身份快路径必须同时看壳状态，否则换会话后抽屉高亮不更新',
  );
});
