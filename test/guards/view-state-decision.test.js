// 视图状态收口：页面分类与恢复导航判定只在 view_state 纯函数里做一次。
// 行为由 Rust 单测（view_state.rs 的 7 个用例）穷举保证；这份守卫只锁接线结构，
// 防止未来把 recover_active_view 改回「裸 scheme + same_origin」——那条老路会
// 把原生本地页 http://tauri.localhost/ 当远程页，后台恢复时把它冲成网页。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readVS = (p) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8');
const rust = readVS('app/src-tauri/src/lib.rs');
const viewState = readVS('app/src-tauri/src/view_state.rs');

// 截出 recover_active_view 函数体（从定义到下一个顶层 fn 注释块）。
function recoverBody() {
  const start = rust.indexOf('fn recover_active_view(');
  assert.ok(start >= 0, '应能找到 recover_active_view');
  const end = rust.indexOf('/// 一键分屏', start);
  return rust.slice(start, end > start ? end : start + 3000);
}

test('页面分类用显式 host 判定，不再从 scheme 猜', () => {
  assert.match(viewState, /pub\(crate\) const LOCAL_APP_HOST: &str = "tauri\.localhost"/,
    '本地 app host 只能是 tauri.localhost 一处定义');
  assert.match(viewState, /classify_page/, '必须有页面分类纯函数');
  assert.match(viewState, /parsed\.host_str\(\) == Some\(local_host\)/,
    '本地页判据必须是 host 相等，不是 scheme');
});

test('恢复导航只有一个判定口 decide_recovery_navigation', () => {
  assert.match(viewState, /pub\(crate\) fn decide_recovery_navigation/, '判定必须是纯函数');
  assert.match(viewState, /classify_page\(current_url, local_host\) != PageKind::Remote/,
    '非远程页一律不导航，这条挡住原生页被冲成网页');
});

test('recover_active_view 的 mobile 分支过纯函数，不再裸判 scheme', () => {
  const body = recoverBody();
  assert.match(body, /view_state::decide_recovery_navigation/,
    'mobile 恢复导航必须先过统一决策纯函数');
  assert.match(body, /view_state::LOCAL_APP_HOST/, '本地 host 用单一常量，不硬编码');
  assert.doesNotMatch(body, /matches!\(cur\.scheme\(\), "http" \| "https"\)/,
    '不得再用裸 scheme 判定——它会把 tauri.localhost 误判为远程页');
});

// page_on_relay 是「当前页在哪」的第二套判定，connect_to 的 must_reload 靠它。
// 收口到同一原语后，recover / connect_to 共用一份判据，不再各拼 scheme + host。
function pageOnRelayBody() {
  const start = rust.indexOf('fn page_on_relay(');
  assert.ok(start >= 0, '应能找到 page_on_relay');
  const end = rust.indexOf('/// 桌面端没有中继', start);
  return rust.slice(start, end > start ? end : start + 1600);
}

// 切模式回包（Method::ViewMode）产出 {mode,url} 给 Kotlin 导航。
// url 由 Rust 拼，必须过统一分类原语标注 pageKind——Kotlin/前端据此显式区分
// 「原生本地页 vs 远程整页」，不再从 scheme 猜（http 也可能是远程页）。
const bridge = readVS('app/src-tauri/src/native_bridge.rs');

test('切模式回包过统一分类原语，显式下发 pageKind', () => {
  const start = bridge.indexOf('Method::ViewMode =>');
  assert.ok(start >= 0, '应能找到 ViewMode 回包分支');
  const end = bridge.indexOf('Method::', start + 20);
  const body = bridge.slice(start, end > start ? end : start + 2200);
  assert.match(body, /view_state::page_kind_label/,
    '回包必须先过统一分类原语（page_kind_label 内部调 classify_page）判断落地页类别');
  assert.match(body, /pageKind/,
    '回包要显式带 pageKind，让订阅者不再从 url 的 scheme 猜页面类别');
  assert.match(viewState, /pub\(crate\) fn page_kind_label/,
    'PageKind 到下发字符串的转换是纯函数，可被单测穷举');
});

test('原生落地链接被分类为 LocalApp', () => {
  // 这个行为由 Rust 单测保证；守卫只锁「本地落地链接也是 http，判据必须是 host」。
  assert.match(viewState, /recovery_never_navigates_local_app_page/,
    '必须有「原生页也是 http，但不能当远程页」的回归用例');
});

test('回环页判定收口到 view_state，原生本地页不再被当成 relay', () => {
  assert.match(viewState, /pub\(crate\) fn is_relay_host_page/,
    '必须有统一的回环页判定纯函数');
  const body = pageOnRelayBody();
  assert.match(body, /view_state::is_relay_host_page/,
    'page_on_relay 必须先过统一分类：先排除原生本地页再认回环 host');
  assert.doesNotMatch(body, /cur\.scheme\(\) != "http"/,
    '不得再裸判 scheme；本地 app 页也是 http，会被误当 relay');
});
