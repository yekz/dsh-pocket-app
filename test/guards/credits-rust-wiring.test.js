// 结构守卫：积分端点的 Rust 消费侧接线不能被合并静默拆掉。
// 与 artifacts-wiring.test.js 同款：端点常量、事件 kind、push_event 三处若缺一处，
// 单测各自仍绿，但原生右栏永远收不到积分——所以钉住源码。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
// assert.match 失败会整份打印 lib.rs（34 万字符），读数淹没在噪音里；这里只报结论。
const has = (text, re, msg) => assert.ok(re.test(text), msg);

test('Rust 积分端点与事件 kind 各只定义一次', () => {
  const rust = read('app/src-tauri/src/lib.rs');
  has(rust, /const CREDITS_PATH: &str = "\/__dsh-pocket\/credits";/, '缺 CREDITS_PATH 常量');
  has(rust, /const KIND_CREDITS: &str = "credits";/, '缺 KIND_CREDITS 常量');
  assert.equal(rust.split('"/__dsh-pocket/credits"').length - 1, 1, 'credits 路径只许在常量处写一次（SSOT）');
});

test('Rust 积分 URL 与产物同构：带 token 参数', () => {
  const rust = read('app/src-tauri/src/lib.rs');
  has(rust, /fn credits_url\(base: &str, pin: &str\) -> String \{[\s\S]*?CREDITS_PATH[\s\S]*?token=/, 'credits_url 必须引用 CREDITS_PATH 并带 token');
});

test('Rust 积分聚合的取数 / 签名 / 差分出口齐全', () => {
  const rust = read('app/src-tauri/src/lib.rs');
  has(rust, /fn fetch_credits/, '取数必须单独一处');
  has(rust, /fn credits_entry_json/, '每台机器一行');
  has(rust, /fn collect_credits/, '聚合是唯一取数出口');
  has(rust, /fn credits_signature/, '签名去掉时间戳才不会恒变');
  has(rust, /fn recompute_credits/, '签名变更才广播');
  has(rust, /fn spawn_credits_sync/, '启动线程兜底轮询');
});

test('Rust 积分的两路广播接线钉死：原生 push_event + Tauri 事件', () => {
  const rust = read('app/src-tauri/src/lib.rs');
  has(rust, /push_event\(KIND_CREDITS, &payload\)/, '原生右栏走 push_event');
  has(rust, /app\.emit\("pocket:\/\/credits"/, 'Tauri 事件面');
});

test('AppState 持有积分快照与总线，Default 初始化', () => {
  const rust = read('app/src-tauri/src/lib.rs');
  has(rust, /credits_snapshot: serde_json::Value/, 'AppState 缓存快照');
  has(rust, /credits_snapshot: serde_json::json!\(\{ "at": 0, "servers": \[\] \}\)/, 'Default 初始化空快照');
  has(rust, /credits_bus: Arc<SessionsBus>/, 'AppState 积分总线');
  has(rust, /credits_bus: Arc::new\(SessionsBus::new\(\)\)/, 'Default 初始化总线');
});

test('启动时起积分同步线程，地址簿/网络变更 bump_gen', () => {
  const rust = read('app/src-tauri/src/lib.rs');
  has(rust, /spawn_credits_sync\(app\.handle\(\)\.clone\(\), shared\.clone\(\)\)/, 'setup 里启动线程');
  const bumps = rust.split('credits_bus.bump_gen()').length - 1;
  assert.ok(bumps >= 5, `地址簿/网络/密码变更处共 ${bumps} 次 bump_gen，不能漏`);
});

test('产品 URL 带当前会话 id，产物端点按会话取数', () => {
  const rf = read('app/src-tauri/src/lib.rs');
  assert.match(rf, /fn artifacts_url\([^)]*session[^)]*\)/, '产物 URL 构造必须接收 sessionId');
  assert.match(rf, /url\.push_str\("&session="\)/, 'URL 要带 session 参数');
});
