import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// 用户可见的「当前线路延时」只能有一个口径、一处来源。
//
// 起因（2026-11-18 真机）：同一时刻顶栏写「中转 890ms」、诊断面板写「中转 · 23ms」、
// 面板的「完整请求 · 中转」写 134ms。三个数各自都没算错，但量的是三样东西：
// 纯链路（TCP 握手，status.ms 与 *_conn_ms）、完整请求（*_ms）、以及抽屉里那个
// 只画一次就不再更新的陈旧文本。用户没法从三个数里读出「现在到底多快」。
//
// 定死：用户可见读数＝纯链路（文档 §2.4 的既有承诺，也是换线与超时判定用的量）。
// 完整请求只在诊断面板里作为拆解显示，且必须是完整请求字段，不能拿纯链路顶替。

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

const topBar = read('app/src-tauri/android/native/TopBarView.kt');
const drawer = read('app/src-tauri/android/native/DrawerView.kt');
const settings = read('app/src-tauri/android/native/SettingsView.kt');
const panel = read('app/src-tauri/android/native/HeartbeatPanel.kt');
const main = read('app/src/main.js');

test('顶栏读数取当前线路的纯链路数，不自己按线路挑字段', () => {
  assert.match(topBar, /val ms = current\.ms\b/, '顶栏要直接读 status.ms（当前线路纯链路），别按 channel 各取一套');
  assert.doesNotMatch(topBar, /current\.lanMs|current\.wanMs|current\.tailcatMs/, '顶栏不许再读完整请求字段，否则和诊断面板不同源');
});

test('抽屉读数与顶栏同源，同样取当前线路的纯链路数', () => {
  assert.match(drawer, /next\?\.ms \?: 0L/, '抽屉要用 status.ms，别按线路挑完整请求字段');
  assert.doesNotMatch(drawer, /line\.lanMs|line\.wanMs|line\.tailcatMs/, '抽屉不许读完整请求字段');
});

test('抽屉读数随每次状态到齐重画，不停在打开那一刻', () => {
  const at = drawer.indexOf('fun refreshLines()');
  assert.ok(at > 0, '要有 refreshLines()');
  const body = drawer.slice(at, drawer.indexOf('fun openHeartbeat', at));
  assert.match(body, /slot\.apply\(line\)/, 'refreshLines 必须把读数一起重设（apply），只重绑心跳条会让数字永远停在旧值');
  assert.match(drawer, /valueView\.text = when/, 'apply 里要把读数文本重设一遍');
});

test('设置页三条线的延时都用纯链路', () => {
  assert.match(settings, /lineRow\("内网", server\.lanUrl, st\?\.lanOk, st\?\.lanConnMs \?: 0L\)/, '内网行要用 lanConnMs');
  assert.match(settings, /lineRow\("中转", server\.wanUrl, st\?\.wanOk, st\?\.wanConnMs \?: 0L\)/, '中转行要用 wanConnMs');
  assert.match(settings, /lineRow\("Tailcat", server\.tailcatUrl, st\?\.tailcatOk, st\?\.tailcatConnMs \?: 0L\)/, 'Tailcat 行要用 tailcatConnMs');
});

test('诊断面板的「完整请求」行必须真的是完整请求，不能拿纯链路顶替', () => {
  assert.doesNotMatch(panel, /tailcatConnMs \?: status\.tailcatMs/, 'Tailcat 那条把纯链路（conn）当完整请求写了，和另外两条线的口径不一致');
  assert.match(panel, /lineValue\(status\.tailcatOk, status\.tailcatMs, status\.tailcatNote\)/, 'Tailcat 的完整请求要看 tailcatMs');
});

test('网页侧抽屉与机器卡片的延时同样读当前线路的纯链路数', () => {
  assert.match(main, /ms: st\.ms\b/, '抽屉线路读数要用 st.ms');
  assert.doesNotMatch(main, /ms: st\.lanMs|ms: st\.wanMs|ms: st\.tailcatMs/, '网页侧不许再读完整请求字段');
});
