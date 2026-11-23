// 全自动 tailcat 的跨端契约守卫（Kotlin ↔ Rust ↔ 电脑端）。
// 手机扫添加码后，凭已通的内网/公网通道自动注册 nodekey 并建隧道，无需配对码。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const NATIVE_DIR = 'app/src-tauri/android/native';
const RUST = 'app/src-tauri/src/lib.rs';
const BRIDGE = 'app/src-tauri/src/native_bridge.rs';

test('手机端：TailcatBridge 持久化私钥并暴露稳定 nodekey', () => {
  const src = read(`${NATIVE_DIR}/TailcatBridge.kt`);
  assert.match(src, /NodePrivateKey/, '必须用 NodePrivateKey 建连，才能拿到稳定公钥');
  assert.match(src, /privateKey\s*=\s*nodePrivateKey|privateKey = /, 'connect 要把私钥传给 ClientConfiguration');
  assert.match(src, /nodekey\(\)/, '要暴露 nodekey() 给上层上报');
  assert.match(src, /nodekey:/, 'nodekey 必须是 nodekey: 前缀格式');
});

test('手机端：刷新 bootstrap 后上报 nodekey 给 Rust', () => {
  const src = nativeSource();
  assert.match(src, /shell\.tailcatIdentity/, '连上后要经 submit 把 nodekey 报给 Rust');
  assert.match(src, /TailcatBridge\.nodekey\(\)/, '上报内容取持久化的 nodekey');
});

test('Rust：接收并保存手机 nodekey', () => {
  const src = read(BRIDGE);
  assert.match(src, /TailcatIdentity/, 'native_bridge 要有 TailcatIdentity 命令');
  assert.match(src, /shell\.tailcatIdentity/, '路由要登记 shell.tailcatIdentity');
});

test('Rust：探测通内网/公网后自动 POST tailcat.enroll 并写回 tc 地址', () => {
  const src = read(RUST);
  // 注册走代理本地短路端点（认 ?token=），不是 /dsh-pocket/* RPC 通道（只认浏览器 cookie，会 401）。
  assert.match(src, /__dsh-pocket\/tailcat-enroll/, '要 POST 本地短路端点 tailcat-enroll');
  assert.match(src, /nodekey/, 'POST 载荷带 nodekey');
  assert.match(src, /tailcat_url\s*=\s*addr|tailcatUrl/, 'enroll 回的 tc 地址要写回 server.tailcatUrl');
});
