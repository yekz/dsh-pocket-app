// 单一权威 ViewState：导航身份 + 模式 + 页面类别收口成一个计算投影，
// 让 Kotlin 三栏 / 前端 / adb 验证钩子订阅同一份 shape。
// 行为由 view_state.rs 的 Rust 单测穷举；这份守卫锁「所有下发口都走这个投影」，
// 防止未来某个下发口又自己拼字段、重新分裂出第二份状态。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readVS = (p) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8');
const viewState = readVS('app/src-tauri/src/view_state.rs');
const lib = readVS('app/src-tauri/src/lib.rs');
const bridge = readVS('app/src-tauri/src/native_bridge.rs');

function navStateBody() {
  const start = lib.indexOf('pub(crate) fn nav_state_payload(');
  assert.ok(start >= 0, '应能找到 nav_state_payload');
  const end = lib.indexOf('\n}', start);
  return lib.slice(start, end > start ? end : start + 3000);
}

function navEventBody() {
  const at = lib.indexOf('push_event("nav"');
  assert.ok(at >= 0, '应能找到 nav 事件下发');
  // 窗口往前扩，覆盖紧邻的 build_view_state / load_settings 组装代码。
  return lib.slice(Math.max(0, at - 900), at + 1400);
}

test('ViewState 是六字段计算投影，不存 view_mode 副本', () => {
  assert.match(viewState, /pub\(crate\) struct ViewState/, '必须有 ViewState 结构');
  for (const f of ['seq', 'server_id', 'session_id', 'view_mode', 'page_kind', 'url']) {
    assert.match(viewState, new RegExp(`\\b${f}\\b`), `ViewState 必须含字段 ${f}`);
  }
  assert.match(viewState, /pub\(crate\) fn build_view_state/, '必须有纯函数组装投影');
  assert.match(viewState, /classify_page\(Some\(url\), LOCAL_APP_HOST\)/,
    'page_kind 必须由 classify_page 从 url 推导，不从 scheme 猜');
  assert.match(viewState, /fn to_json/, '投影必须有统一下发 shape');
  assert.match(viewState, /"viewMode"/, '投影 shape 要带 viewMode');
  assert.match(viewState, /"pageKind"/, '投影 shape 要带 pageKind');
});

test('nav 事件经 build_view_state 下发统一 shape', () => {
  const body = navEventBody();
  assert.match(body, /view_state::build_view_state/, '导航事件必须过统一投影');
  assert.match(body, /load_settings\(app\)\.view_mode/,
    'view_mode 从 settings 权威现取，不在 NavTarget 存副本');
  assert.match(body, /to_json\(\)/, '用投影的统一 shape 下发');
});

test('navState 验证钩子下发同一份 ViewState 投影', () => {
  const body = navStateBody();
  assert.match(body, /view_state::build_view_state/, '验证钩子必须过同一投影');
  assert.match(body, /to_json\(\)/, '用投影的统一 shape 下发');
  assert.match(body, /view_mode/, 'view_mode 由调用点从权威传入');
});

test('切模式回包也过同一投影原语', () => {
  const start = bridge.indexOf('Method::ViewMode =>');
  assert.ok(start >= 0, '应能找到 ViewMode 回包');
  const end = bridge.indexOf('Method::', start + 20);
  const body = bridge.slice(start, end > start ? end : start + 2200);
  assert.match(body, /view_state::/, '切模式回包必须过 view_state 统一原语');
});
