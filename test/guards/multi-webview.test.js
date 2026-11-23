import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { nativeSource } from '../helpers/native-source.js';

/**
 * 每台电脑一个常驻 WebView 的守卫。
 *
 * 关键不变量：
 * - 两台电脑必须落在不同回环 IP 上（cookie 按域名共享，只换端口挡不住串味）。
 * - 常驻台数有上限，淘汰按 LRU，且不能淘汰当前台。
 * - 每个自建 WebView 都要注入三座桥，否则页面里的 PocketUI 调用直接失效。
 * - 首次用一台机器要先选槽位、把端口告诉 Rust，否则算出的回环地址是 A 的。
 * - 回收时要 destroy + 关该槽位中继。pauseTimers 是进程级的，绝不逐页调。
 */

const root = new URL('../../', import.meta.url);
const read = (p) => {
  try {
    return readFileSync(new URL(p, root), 'utf8');
  } catch {
    return '';
  }
};

const relay = read('app/src-tauri/android/native/LineRelay.kt');
const shell = nativeSource();
const lib = read('app/src-tauri/src/lib.rs');
const bridge = read('app/src-tauri/src/native_bridge.rs');
const gradle = read('tools/patch-android-gradle.mjs');

test('两台电脑用两个回环 IP，cookie 才不会串', () => {
  assert.match(relay, /RELAY_IP_A\s*=\s*"127\.0\.0\.2"/, '槽位 A 的 IP');
  assert.match(relay, /RELAY_IP_B\s*=\s*"127\.0\.0\.3"/, '槽位 B 的 IP');
  assert.match(relay, /RELAY_PORT_A\s*=\s*47821/);
  assert.match(relay, /RELAY_PORT_B\s*=\s*47822/);
  const libIp = /RELAY_IP_B: &str = "([^"]+)"/.exec(lib);
  const ktIp = /RELAY_IP_B\s*=\s*"([^"]+)"/.exec(relay);
  assert.ok(libIp && ktIp, '两边都要有 B 的 IP 常量');
  assert.equal(libIp[1], ktIp[1], 'Rust 与 Kotlin 的 B 槽 IP 必须一致');
});

test('中继按槽位建实例，每个实例绑自己的 IP 与端口', () => {
  assert.match(relay, /class RelayInstance/, '中继从单例改成按槽位的实例');
  assert.match(relay, /ServerSocket\([^)]*ip[^)]*\)|InetAddress\.getByName\(([^)]*ip|t\.ip|this\.ip)/, '绑自己的 IP');
  assert.match(relay, /object LineRelay/, '保留门面，老调用点不用改');
  assert.match(relay, /fun forMachine\(/, '按机器取实例');
});

test('常驻 WebView 有台数上限与 LRU 淘汰，且不淘汰当前台', () => {
  const pool = read('app/src-tauri/android/native/ResidentWebViewPool.kt');
  assert.match(pool, /MAX_RESIDENT_WEBVIEWS\s*=\s*2/, '台数上限是一处常量');
  assert.match(pool, /RESIDENT_IDLE_MS/, '闲置回收时长');
  assert.match(pool, /lastUsedAt/, '每次用要更新时间');
  assert.match(pool, /fun evict\(/, '要有淘汰函数');
  assert.doesNotMatch(pool, /evict\(current\)/, '不能直接淘汰当前台');
  assert.match(pool, /loadUrl\("about:blank"\)/, '淘汰前先断 SSE/WS');
  assert.match(pool, /\.destroy\(\)/, '淘汰要 destroy');
  // pauseTimers 是进程级请求，逐页调会把刚显示的页一起冻住；只做全局 resume。
  assert.match(pool, /resumeTimers\(/, '切回要做一次全局 resume');
  assert.doesNotMatch(pool, /entries\[[^\]]*\]\?\.view\?\.pauseTimers\(\)/, '绝不逐页 pauseTimers');
});

test('首次用一台机器先选槽位，把端口告诉 Rust 再算回环地址', () => {
  // relaySlots 是 WebView 建好后的异步通知，晚于 residentTarget。不显式带端口，
  // B 槽首次使用会拿到 A 的地址，页面加载在没起中继的口上白屏。
  assert.match(shell, /pool\.ensure\(serverId\)/, '首次先登记槽位');
  assert.match(shell, /\.put\("port", portHint\)/, 'residentTarget 请求要带端口提示');
  assert.match(bridge, /field\(params, "port"\)/, 'Rust 读端口提示');
  assert.match(bridge, /remember_relay_port\(/, 'Rust 先记住端口');
  assert.match(lib, /pub\(crate\) fn remember_relay_port\(/, '要有登记函数');
  assert.match(shell, /pool\.loadIntoSlot\(serverId, url\)/, '拿到 Rust 算出的地址再加载');
});

test('切回 A 槽用稳定主 WebView 引用，不被 attachWebView 的 repoint 带偏', () => {
  const pool = read('app/src-tauri/android/native/ResidentWebViewPool.kt');
  assert.match(pool, /private val mainWebView: WebView\? = shell\.currentWebView\(\)/, '建池时留住主 WebView');
  // evaluate 与切页都不能用会被 repoint 的 currentWebView()。
  const evaluate = pool.slice(pool.indexOf('fun evaluate('));
  assert.doesNotMatch(evaluate.slice(0, 400), /shell\.currentWebView\(\)/, 'evaluate 不用 currentWebView');
});

test('onLowMemory 回收非当前页', () => {
  assert.match(shell, /fun onLowMemory\(\)/, '壳要接内存告警');
  assert.match(shell, /residentPool\?\.releaseAllButCurrent\(\)/, '告警要落到常驻池');
  // Android 只会调 Activity.onLowMemory()，不往壳里传——MainActivity 必须显式转发。
  assert.match(gradle, /override fun onLowMemory\(\)/, 'MainActivity 要 override');
  assert.match(gradle, /shell\?\.onLowMemory\(\)/, 'MainActivity 要转发给壳');
});

test('自建 WebView 要注入全部桥与 NativeShell', () => {
  const pool = read('app/src-tauri/android/native/ResidentWebViewPool.kt');
  const gradleBridge = read('tools/patch-android-gradle.mjs');
  assert.match(gradleBridge, /fun bindWebView\(/, '绑定逻辑要可复用');
  for (const bridgeName of ['PocketOrientation', 'PocketNotify', 'PocketUI']) {
    assert.match(pool, new RegExp(bridgeName), `自建页要注入 ${bridgeName}`);
  }
  assert.match(pool, /attachWebView/, '自建页也要挂 NativeShell');
});

test('Rust 按机器算中继地址，page_on_relay 覆盖两个槽', () => {
  assert.match(lib, /fn relay_addr_for\(/, '按机器取 IP:端口');
  assert.match(lib, /fn relay_port_for\(/, '按机器取端口');
  assert.match(lib, /fn effective_relay_addr\(/, '要验活');
  assert.match(lib, /fn page_on_relay\(app: &AppHandle\) -> bool/, '仍保留同名判定');
  // 单 WebView：页面停在哪个地址就是哪个地址，判定读主 WebView 的 URL。
  // （常驻池关闭时这才是对的口径；池若重新打开，要改成按机器判。）
  const fn = lib.slice(lib.indexOf('fn page_on_relay(app: &AppHandle) -> bool'));
  // 收口到 view_state 统一原语：host 白名单判定挪进 is_relay_host_page（纯函数，
  // 由 Rust 单测穷举两个槽位），page_on_relay 只负责取当前 URL 后转交。
  assert.match(fn.slice(0, 700), /view_state::is_relay_host_page/, '回环判定过统一原语');
  assert.match(fn.slice(0, 700), /RELAY_IP_A,\s*RELAY_IP_B/, '两个回环 IP 都传给原语');
  assert.doesNotMatch(fn.slice(0, 700), /VIEW_MACHINE/, '单 WebView 下不靠 VIEW_MACHINE');
});

test('Kotlin 把槽位分配报给 Rust', () => {
  assert.match(bridge, /Method::RelaySlots/, '新增桥方法');
  assert.match(bridge, /"shell\.relaySlots"/, '路由要注册');
  assert.match(shell, /shell\.relaySlots/, '壳要上报');
  assert.match(lib, /fn set_relay_slots\(/, 'Rust 要记住分配');
});

test('换电脑时切到常驻页而不是导航', () => {
  assert.match(shell, /fun hasResident\(/, '壳要能查这台是否已常驻');
  assert.match(shell, /pool\.evaluate\(/, '切过去后把点开会话的脚本注入进去');
  // 脚本由 Rust 的 resident_target 算（open_session_js 里有 __dshPocketOpenSession），
  // 壳不再自己拼——这样页面钩子升级时只改一处。
  const resident = lib.slice(lib.indexOf('pub(crate) fn resident_target('));
  const fn = resident.slice(0, resident.indexOf('\n}', resident.indexOf('{')) + 2);
  assert.match(fn, /open_session_js\(session_id, workspace\)/, '常驻切会话走点开脚本，不导航');
});

test('常驻池默认关闭，单 WebView 是主路径', () => {
  // 池子留着（能再开），但默认必须关：开着时真机连出「点 A 打开 B」「切过去闪退」。
  assert.match(shell, /private const val RESIDENT_WEBVIEWS = false/, '默认关');
  assert.match(shell, /fun configureResidentPool\(configurator: WebViewConfigurator\) \{\s*\n\s*if \(!RESIDENT_WEBVIEWS\) return/,
    '注入配置器时先看开关，关着就不建池');
  const pool = shell.slice(shell.indexOf('val pool = residentPool'));
  assert.match(pool, /if \(pool != null\)/, '没池就走原来的单 WebView 路径');
});
