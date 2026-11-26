// 切网时效：手机只走 JNI 的 shell.setLanCapable，不走网页的 online/offline 事件。
// 那条路径以前只改一个布尔值，退避不动、net_rev 不动，于是关掉 Wi-Fi 后
// 要等下一轮（最长 320 秒）才重探——用户看到的就是「半天没反应」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readNative } from '../helpers/native-source.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const bridge = read('app/src-tauri/src/native_bridge.rs');
const lib = read('app/src-tauri/src/lib.rs');
const main = read('app/src/main.js');
const policy = read('app/src-tauri/src/switch.rs');
const viewState = read('app/src-tauri/src/view_state.rs');

test('JNI 上报网络变化要清退避并立刻补探', () => {
  const start = bridge.indexOf('Method::SetLanCapable =>');
  assert.ok(start !== -1, 'JNI 侧要处理 shell.setLanCapable');
  const body = bridge.slice(start, start + 2600);
  assert.match(body, /st\.net_rev = st\.net_rev\.wrapping_add\(1\)/, '换网要让轮询线程立刻到点');
  assert.match(body, /for mem in st\.probe_mem\.values_mut\(\)/, '退避计数要清零，否则顶着 320 秒');
  assert.match(body, /st\.sessions_bus\.bump_gen\(\)/, '线路变了，订阅连接池要重连');
  assert.match(body, /spawn_throttled\(&STATUS_PROBE_AT/, '要直接踢一轮探测，不等轮询线程醒');
  assert.match(body, /crate::emit_status_if_changed/, '要先把「切换中」推给界面');
});

test('换网要作废旧读数：所有线路标 switching，探测写回时清掉', () => {
  const mark = lib.slice(lib.indexOf('fn mark_network_changed'));
  assert.match(mark.slice(0, 900), /ls\.switching = true/, '换网后旧读数作废');
  const store = lib.slice(lib.indexOf('fn store_probe'));
  assert.match(store.slice(0, 1200), /switching = false/, '新一轮探测写回时清掉切换中');
});

test('网页侧网络事件也要清退避', () => {
  assert.match(main, /invoke\('notify_network_changed'/, 'online/offline 要通知后端换网');
  const notify = lib.slice(lib.indexOf('fn notify_network_changed'));
  assert.match(notify.slice(0, 1200), /mark_network_changed/, '通知要走同一份换网处理');
  assert.match(notify.slice(0, 1200), /emit_status_if_changed/, '立刻推状态，别等探测');
});

test('切网不能把「内网恢复」当成「当前线路恢复」', () => {
  // 走中转时内网恒不通，Wi-Fi 回来内网 false→true 会被误判成当前线路恢复，
  // 于是整页重载。恢复判定必须按 active 记的那条线取通断。
  const recover = lib.slice(lib.indexOf('let mut did_recover = false'));
  assert.match(recover.slice(0, 1400), /s\.ok_for\(line\)/, '按 active 那条线判通断');
  assert.doesNotMatch(recover.slice(0, 1400), /== "wan"/, '不许再用字面量分支');
});

test('三条线路的入口查找与密码预检都不能只认 lan/wan', () => {
  // 漏一条线的后果：从那条线打开的页再点同一台机器，认不出已有视图 → 整页重载；
  // 待办会话排到错误 label；预检拿错密码去问另一条线。
  assert.match(lib, /for ch in \["lan", "relay", "tailcat"\]/, '密码预检覆盖三条线');
  const loops = lib.match(/for ch in \["lan", "relay", "tailcat"\]/g) ?? [];
  assert.equal(loops.length, 2, '两处都要覆盖三条线：复用已有视图、密码预检');
  const parse = lib.slice(lib.indexOf('fn parse_view_label'));
  assert.match(parse.slice(0, 700), /line::LineId::parse\(ch\)\.is_none\(\)/, 'label 反解只认 LineId 认识的线路名');
  assert.match(lib, /fn line_uses_wan_pin\(ch: &str\) -> bool/, '密码归属抽成一个判据，Tailcat 与中转共用');
  assert.match(lib, /Some\(line::LineId::Relay\) \| Some\(line::LineId::Tailcat\)/, 'Tailcat 吃中转那套密码');
});

test('换网后不重载页面：同 origin 只让页面自己重连', () => {
  // 换线路 = 换 origin = 必须重新导航，草稿与滚动位置全丢。所以同 origin 的恢复
  // 一律交给页面自己的 SSE / WebSocket 重连，不走导航。
  // 选线判定抽成独立纯函数（src/switch.rs）才可测：时间轴由调用方传入。
  assert.match(lib, /switch::decide\(/, '选线判定抽成独立纯函数才可测');
  assert.match(policy, /pub fn decide\(/, '判定本身就是个纯函数');
  const recover = lib.slice(lib.indexOf('fn recover_active_view'), lib.indexOf('fn recover_active_view') + 2600);
  // 桌面端在 recover 里就地判 same_origin；移动端已收口到 view_state 纯函数，
  // 那条判据现在住在 decide_recovery_navigation 里。两处都要在同 origin 时跳过导航。
  assert.match(recover, /same_origin\(&?cur, &parsed\)/, '桌面端同 origin 跳过导航');
  assert.match(viewState, /fn decide_recovery_navigation/, '移动端恢复判定收口到纯函数');
  assert.match(viewState, /same_origin\(&cur, &target\)/, '纯函数内同 origin 跳过导航');
});

test('页面停在回环口时按偏好回切，不再只认「当前线路断了」', () => {
  // 页面固定在 127.0.0.1 之后，换线只是换中继的转发目标，不导航、不丢视图。
  // 这时还按「只有断了才换」办，Wi-Fi 回来会永远停在次优的中转线上。
  //
  // 现在「什么时候值得换」整块搬进了 src/switch.rs 的七条规则，看门狗只负责喂数据；
  // 所以这里断言的是接入方式，不再断言那个带 seamless 参数的旧判定式。
  assert.match(policy, /SwitchReason::Upgrade/, '偏好更高且明显更快的线可用时要能升级');
  assert.match(policy, /UPGRADE_HOLD_MS/, '升级前要稳住一段时间，避免抖');
  const from = lib.indexOf('let mut switch_to');
  // 截到「真的去切」为止：这一段就是全部判定逻辑，不走字面长度猜。
  const wd = lib.slice(from, lib.indexOf('if let Some(ch) = switch_to', from));
  assert.match(wd, /switch::decide\(/, '看门狗把这一轮探测结果交给统一策略');
  assert.match(wd, /switch::Probe/, '三条线路的结果都喂进去，不需要谁先谁后');
  // 「页面在不在回环口」只影响这次切换要不要重新导航，不再当豁免条件。
  assert.match(wd, /navigate=\{navigates\}/, '只记录这次切换会不会重新导航');
  assert.doesNotMatch(wd, /page_on_relay\(&app\)[\s\S]{0,120}switch_to = None/, '页面在不在回环口不影响是否换线');
  // 目标那条线没存密码时切过去只会换来 401 登录页，比留在能用的线上更糟。
  assert.match(wd, /lan_pin/, '升级前要有密码，否则那条线不当候选');
});

test('原生壳常驻监听网络变化，且抽屉开着时补拉状态', () => {
  const shell = readNative('NativeShell.kt');
  // init 里注册：只在 mount 里注册的话，用户停在会话页拔 Wi-Fi 没人通知 Rust。
  const init = shell.slice(shell.indexOf('init {'), shell.indexOf('init {') + 400);
  assert.match(init, /registerNetworkWatch\(\)/, '网络监听要在构造时注册，不依赖抽屉是否打开');
  assert.doesNotMatch(shell, /fun unmount\(\)[\s\S]{0,200}unregisterNetworkWatch/, '卸载不再注销监听');
  assert.match(shell, /if \(drawer != null\) refreshStatus\(\)/, '抽屉开着时用低频轮询兜住丢失的状态推送');
});

test('抽屉与顶栏显示同一个数：都取 status.ms（当前线路纯链路）', () => {
  // 以前两边各按 channel 挑一套字段，同一时刻能显示两个数（真机 890 与 23）。
  // 现在统一读 status.ms：一处算、多处读。
  const drawer = read('app/src-tauri/android/native/DrawerView.kt');
  assert.match(drawer, /val switching = next\?\.switching == true/, '抽屉按当前状态重算读数');
  assert.doesNotMatch(drawer, /line\.lanMs|line\.wanMs|line\.tailcatMs/, '抽屉不按线路各取一套');
  const top = read('app/src-tauri/android/native/TopBarView.kt');
  assert.match(top, /val ms = current\.ms\b/, '顶栏取 status.ms');
});
