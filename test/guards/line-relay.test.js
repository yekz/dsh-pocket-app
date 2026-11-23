// 手机端统一本地回环口：页面永远停在 http://127.0.0.1:<port>，换线只换转发目标。
//
// 为什么值得一条守卫：这条链路的每一段单独看都「能跑」，缺一段就会退回旧行为，
// 而旧行为的表现是「换网时整页重载」——不是报错，只是用户体验变差，测试不盯就没人发现。
// 五段缺一不可：Kotlin 起中继、Rust 把目标推给它、Rust 导航时用回环地址、
// 中继自己补 Host 与 token、中继保住 keep-alive。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const relay = () => read('app/src-tauri/android/native/LineRelay.kt');
const shell = () => nativeSource();
const rust = () => read('app/src-tauri/src/lib.rs');

test('Kotlin 只监听回环 IP 起本机端口，不对外', () => {
  const src = relay();
  // 每台电脑绑自己的回环 IP（A=127.0.0.2 / B=127.0.0.3），都是 127/8 段：
  // 绑 0.0.0.0 等于把免登录入口开给同网段，这条不许松。IP 从构造参数来，
  // 所以这里钉「从 ip 参数解析 bindAddr、且两个常量都是 127.0.0.x」。
  assert.match(src, /class RelayInstance\(val ip: String, val port: Int\)/, '每个实例绑自己的 ip/port');
  assert.match(src, /val bindAddr = InetAddress\.getByName\(ip\)/, '绑的是实例自己的回环地址');
  assert.match(src, /ServerSocket\(port,\s*\d+,\s*bindAddr\)/, '固定口也绑这个地址');
  assert.match(src, /ServerSocket\(0,\s*\d+,\s*bindAddr\)/, '退回随机口同样绑这个地址');
  assert.match(src, /const val RELAY_IP_A = "127\.0\.0\.2"/, 'A 槽是回环 IP');
  assert.match(src, /const val RELAY_IP_B = "127\.0\.0\.3"/, 'B 槽也是回环 IP');
  assert.doesNotMatch(src, /ServerSocket\([^)]*"0\.0\.0\.0"/, '不许绑全地址');
  assert.match(src, /fun port\(\)/, 'Rust 要拿这个端口拼页面地址');
  assert.match(src, /fun setTarget\(/, '换线只换目标，靠这一个入口');
});

test('原生壳启动就起中继并上报端口，不等抽屉打开', () => {
  const src = shell();
  assert.match(src, /LineRelay\.start\(\)/, '中继要在构造时起来：等用户点开抽屉才起，第一次开页就没有回环口');
  assert.match(src, /"shell\.lineRelayPort"/, '端口必须报给 Rust，否则 Rust 拼不出回环地址');
});

test('原生壳每次状态到齐都应用转发目标', () => {
  const src = shell();
  // 常驻多机：目标要落到它所属机器的那个中继实例，A/B 两台互不干扰；
  // 单机历史路径 machine 为空，forMachine 落默认 A 槽。
  assert.match(src, /LineRelay\.forMachine\([^)]*\)/, '按机器取中继实例');
  assert.match(src, /instance\.setTarget\(/, '应用目标，漏应用就永远停在旧线路');
  assert.match(src, /"lineRelay"/, '从 shell.status 里读目标');
  assert.match(src, /optString\("machine"/, '按 machine 字段分派到对应中继');
});

test('中继自己补 Host 与 token，不把回环地址传给上游', () => {
  const src = relay();
  assert.match(src, /"Host"|Host:/i, '必须重写 Host：上游按 Host 判公网/内网，透传 127.0.0.1 会被当成回环免登录');
  assert.match(src, /token=/, '每请求补 token：换线后旧 cookie 已作废');
});

test('中继保住 keep-alive：按 Content-Length 与 chunked 分帧，101 之后转字节管道', () => {
  const src = relay();
  assert.match(src, /content-length/i, '按长度分帧才能一个连接跑多个请求');
  assert.match(src, /chunked/i, 'SSE 与分块响应都是 chunked');
  assert.match(src, /101/, 'WebSocket 升级后必须停止解析、转原始字节');
});

test('换线不导航页面：回环模式下只更新 active，交给中继换目标', () => {
  const src = rust();
  assert.match(src, /fn relay_entry/, '页面地址要能换成回环口');
  assert.match(src, /fn relay_port\(\)/, '回环口由 Kotlin 上报，Rust 只读');
  assert.match(src, /fn page_on_relay/, '已停在回环口就不该再导航一次');
});

test('状态里带三条线路的转发目标（内网 / 中转 / Tailcat）', () => {
  const src = read('app/src-tauri/src/native_bridge.rs');
  assert.match(src, /"lineRelay"/, '原生壳靠这个字段换目标');
  assert.match(src, /fn relay_target/, '目标由 Rust 算：三条线的地址与密码都在它手里');
});

test('中继转发 WebSocket 升级请求时必须原样保留 Connection: Upgrade', () => {
  // 现象：页面能加载（HTTP 正常），但点工作区一直「正在加载工作区」、会话进不去。
  // 根因：rewriteRequest 把所有 Connection 头改写成 keep-alive，上游因此不做协议升级，
  // 浏览器等不到 101，WebSocket 永远建不起来。
  const relay = read('app/src-tauri/android/native/LineRelay.kt');
  assert.match(relay, /"connection"/, '有处理 connection 头的分支');
  assert.ok(
    /"connection"[\s\S]{0,240}contains\(\s*"upgrade"/i.test(relay),
    'Connection 里带 upgrade 时要原样保留，不能改写成 keep-alive',
  );
  assert.ok(relay.includes('Connection: keep-alive'), '普通请求仍用 keep-alive');
});
