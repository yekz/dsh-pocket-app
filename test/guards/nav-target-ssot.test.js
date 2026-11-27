import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const lib = readFileSync(new URL('../../app/src-tauri/src/lib.rs', import.meta.url), 'utf8');
const bridge = readFileSync(new URL('../../app/src-tauri/src/native_bridge.rs', import.meta.url), 'utf8');
const lineRelay = readFileSync(new URL('../../app/src-tauri/android/native/LineRelay.kt', import.meta.url), 'utf8');
const shell = nativeSource();
const sink = readFileSync(new URL('../../app/src-tauri/android/native/NativeShellSink.kt', import.meta.url), 'utf8');
// gen/ 是 gitignored 的生成物；MainActivity 的权威源是 patch 脚本里的模板。
const activity = readFileSync(new URL('../../tools/patch-android-gradle.mjs', import.meta.url), 'utf8');

// 「当前打开哪台电脑的哪个会话」必须只有一个权威。此前它散在 st.active、
// pocket://status 推送、中继 target、URL 参数、pending_sessions（手机 key 恒 main）、
// DOM 标记六处，切电脑时任一处慢一拍就白屏/错会话/卡几秒。这一组守卫钉住收敛后的形状。

test('唯一的 NavTarget 权威：带 seq 与派生所需的全部字段', () => {
  assert.match(lib, /struct NavTarget\s*\{/, '要有 NavTarget 结构');
  for (const field of ['seq', 'server_id', 'session_id', 'channel', 'relay_port', 'url']) {
    assert.match(lib, new RegExp(`\\b${field}\\s*:`), `NavTarget 要含 ${field}`);
  }
  assert.match(lib, /nav_target\s*:\s*Option<NavTarget>/, 'AppState 持有唯一权威');
  assert.match(lib, /nav_seq_next\s*:\s*u64/, '序号单调源');
});

test('单一写入路径 set_nav_target 同时更新权威、active 缓存与端口', () => {
  assert.match(lib, /fn set_nav_target\s*\(/, '要有单一写入函数');
  // 按花括号配对取整个函数体；固定长度窗口会在新增注释后误判。
  const at = lib.indexOf('fn set_nav_target(');
  assert.ok(at > 0, 'set_nav_target 定义要存在');
  const open = lib.indexOf('{', at);
  let depth = 0;
  let end = -1;
  for (let i = open; i < lib.length; i += 1) {
    if (lib[i] === '{') depth += 1;
    else if (lib[i] === '}') {
      depth -= 1;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  assert.ok(end > 0, 'set_nav_target 函数体要闭合');
  const body = lib.slice(at, end);
  assert.match(body, /nav_target\s*=/, '写权威');
  assert.match(body, /\.active\s*=/, '写 active 缓存');
  assert.match(body, /remember_relay_port\s*\(/, '注册端口，别让页面绕过中继');
});

test('connect_to 不再自己直接写 active，统一走 set_nav_target', () => {
  const at = lib.indexOf('pub(crate) fn connect_to(');
  assert.ok(at > 0);
  // connect_to 很长（约 300 行），set_nav_target 在中后段；取到下一个 fn 之前。
  const tail = lib.slice(at, lib.indexOf('\npub(', at + 10) > 0 ? lib.indexOf('\npub(', at + 10) : at + 30000);
  assert.match(tail, /set_nav_target\s*\(/, '换电脑/切会话都经单一入口');
  assert.doesNotMatch(tail, /st\.active\s*=\s*Some\(\(id\.to_string\(\), chosen\.clone\(\)\)\)/,
    '旧的直接写 active 必须移除，否则又多一处权威');
});

test('pending 用 seq 作 guard，不再让手机恒 main 的 key 被并发点击覆盖', () => {
  assert.match(lib, /pending_seq\s*:\s*HashMap<String, u64>/, '每个 label 记最后接受的 nav seq');
  // session_for_page_load 消费前要比对 seq，旧的加载回合不能偷走新点击的待办。
  const at = lib.indexOf('fn session_for_page_load(');
  assert.ok(at > 0);
  const body = lib.slice(at, at + 900);
  assert.match(body, /pending_seq/, '消费待办时校验 seq');
});

test('可编程验证钩子 shell.navState：Method / route / dispatch 三处同步', () => {
  assert.match(bridge, /NavState,/, 'Method 枚举加 NavState');
  assert.match(bridge, /"shell\.navState"\s*=>\s*Some\(Method::NavState\)/, 'route 映射');
  assert.match(bridge, /Method::NavState\s*=>/, 'dispatch 分支');
  assert.match(lib, /fn nav_state_payload\s*\(/, '结构化的状态快照函数在 lib.rs');
});

test('nav 事件原子下发：Kotlin 收到后同步设目标并回执', () => {
  assert.match(sink, /KIND_NAV\s*=/, '事件通道常量');
  assert.match(shell, /KIND_NAV\s*->/, 'onEvent 分发 nav');
  assert.match(shell, /shell\.navAck|navAck/, '收到 nav 后回执，Rust 收到回执才继续');
});

test('导航请求从中继权威现问目标，不再用可能过时的本地 target', () => {
  assert.match(lineRelay, /shell\.navState/, 'refreshTarget 走权威钩子');
});

test('adb 可编程验证：模板里的广播触发 dump 到文件，不靠截图', () => {
  assert.match(activity, /NAVSTATE/, '广播 action');
  assert.match(activity, /navstate\.json/, '结构化结果落盘路径');
  assert.match(activity, /callSync\(/, '同步读权威快照');
});
