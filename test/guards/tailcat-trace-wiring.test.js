// Tailcat 连接打点接线 + 日志文本选择守卫。
//
// 背景：StartupTrace 在 vendor 层已埋了 20 多个点（derpReady / wgEstablished /
// directValidated / discoProbeStarted 等），但生产路径从不构造它——
// TailcatClient.connect 走的是 connectTraced(..., null)，所有打点空转。
// 结果手机侧只看到兜底标记 timeout:connect-overall，定位不到卡在哪一层。
//
// 这里锁两件事：
// ① TailcatBridge 构造 trace 并传给 connectTraced，再把快照经桥落到 native_log；
// ② 日志页正文与诊断面板的行值可长按选中复制。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const NATIVE = 'app/src-tauri/android/native';

test('TailcatBridge 构造 StartupTrace 并传给 connectTraced，而不是走 trace=null 的 connect', () => {
  const bridge = read(`${NATIVE}/TailcatBridge.kt`);

  assert.match(bridge, /import io\.tailcat\.StartupTrace/, '要 import StartupTrace');
  assert.match(
    bridge,
    /StartupTrace\(\)/,
    '连接时要真的构造一个 trace，否则 vendor 层的打点全是空转',
  );
  assert.match(
    bridge,
    /connectTraced\s*\(/,
    '要走 connectTraced 把 trace 传下去；TailcatClient.connect 内部固定传 null',
  );
  assert.ok(
    !/TailcatClient\.connect\s*\(\s*want\s*,/.test(bridge),
    '不能再用 TailcatClient.connect(want, cfg)：它内部 connectTraced(..., null) 会丢掉 trace',
  );
});

test('TailcatBridge 把 trace 快照经桥上报，落进 native_log', () => {
  const bridge = read(`${NATIVE}/TailcatBridge.kt`);
  const rust = read('app/src-tauri/src/native_bridge.rs');

  assert.match(
    bridge,
    /snapshot\(\)/,
    '要取 trace.snapshot() 才拿得到事件列表',
  );
  assert.match(
    bridge,
    /submit\(\s*"shell\.tailcatTrace"/,
    'trace 快照要经桥上报（Kotlin 侧没有直写 native_log 的通道）',
  );
  assert.match(rust, /TailcatTrace,/, 'native_bridge 要有 TailcatTrace 方法变体');
  assert.match(
    rust,
    /"shell\.tailcatTrace"\s*=>\s*Some\(Method::TailcatTrace\)/,
    'route 表要挂 shell.tailcatTrace',
  );
  assert.match(
    rust,
    /Method::TailcatTrace\s*=>[\s\S]{0,400}?native_log::log/,
    'TailcatTrace 分支要真的写进 native_log，否则日志页看不到',
  );
});

test('engine.start 与 awaitConnected 各自有起止标记，能算出独立耗时', () => {
  const tailcat = read('app/src-tauri/android/tailcat/io/tailcat/Tailcat.kt');

  assert.ok(
    tailcat.includes('engineStartBegin'),
    'engine.start 前要打 engineStartBegin，否则算不出它自己的耗时',
  );
  assert.ok(
    tailcat.includes('engineStartDone'),
    'engine.start 后要打 engineStartDone',
  );
  assert.ok(
    tailcat.includes('awaitConnectedDone'),
    'awaitConnected 后要打 awaitConnectedDone；起点已有 awaitConnectedStart',
  );

  // engine.start 的标记夹住调用点（在 Attempt 里包住调用）。
  const begin = tailcat.indexOf('engineStartBegin');
  const done = tailcat.indexOf('engineStartDone');
  assert.ok(begin > 0 && done > begin, 'engineStartBegin 必须在 engineStartDone 之前');
  assert.ok(
    tailcat.slice(begin, done).includes('engine.start('),
    'engine.start 必须夹在 engineStartBegin 与 engineStartDone 之间',
  );

  // awaitConnected 的标记在函数体内，量的是实际等待而不是调用点。
  const awaitStart = tailcat.indexOf('awaitConnectedStart');
  const awaitDone = tailcat.indexOf('awaitConnectedDone');
  assert.ok(awaitStart > 0 && awaitDone > awaitStart, 'awaitConnectedStart 必须在 awaitConnectedDone 之前');
  const awaitBody = tailcat.slice(awaitStart, awaitDone);
  assert.ok(
    awaitBody.includes('timeout:wg-handshake'),
    'awaitConnectedDone 要打在这个函数的等待循环之后',
  );
});

test('日志页正文可长按选中复制', () => {
  const logView = read(`${NATIVE}/LogView.kt`);
  assert.match(
    logView,
    /body\.setTextIsSelectable\(true\)|body\.textIsSelectable\s*=\s*true/,
    '日志正文要开文本选择，否则只能整页复制',
  );
});

test('诊断面板的行值可长按选中复制', () => {
  const panel = read(`${NATIVE}/HeartbeatPanel.kt`);
  assert.match(
    panel,
    /setTextIsSelectable\(true\)|textIsSelectable\s*=\s*true/,
    '诊断面板的数值要能选中复制（延迟、错误这些正是要贴出来的）',
  );
});
