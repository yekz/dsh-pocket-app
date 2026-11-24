// 导航 503 立即回切（先红）。
// 真机现象：内网切会话时导航权威仍是已关的中转，[nav] ← 503，看门狗 12 秒后才回内网。
// 收到 503 就该当场把这条线判死并走下一条可用线路，不等下一轮探测。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readNative } from '../helpers/native-source.js';

const relay = readNative('LineRelay.kt');
const bridge = readFileSync(new URL('../../app/src-tauri/src/native_bridge.rs', import.meta.url), 'utf8');

test('导航响应 503 触发线路失败上报', () => {
  const at = relay.indexOf('[nav] ← ${resp.status}');
  assert.notEqual(at, -1, '找不到导航响应日志，先恢复这段再谈回切');
  const after = relay.slice(at, at + 900);
  assert.match(after, /resp\.status == 503/, '503 必须单独判定，不能只打日志');
  assert.match(after, /shell\.lineFailed/, '503 必须经桥告诉 Rust 这条线已失效');
});

test('Rust 桥注册了 lineFailed 路由', () => {
  assert.match(
    bridge,
    /"shell\.lineFailed" => Some\(Method::LineFailed\)/,
    'Kotlin 上报了但 Rust 没路由，会静默丢掉回切信号'
  );
});
