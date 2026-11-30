// 守卫：一台电脑离线时不能把另一台的会话扣住。
// 缓存底稿先上屏，每台机器拉完各自推一次，单台总时长有上限。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const lib = () => read('app/src-tauri/src/lib.rs');

test('聚合提供缓存底稿与逐台流式回调', () => {
  const rs = lib();
  assert.match(rs, /fn cached_sessions_payload\(shared: &Shared\)/);
  assert.match(rs, /fn collect_sessions_streaming\(/);
  const at = rs.indexOf('fn collect_sessions_streaming(');
  const body = rs.slice(at, rs.indexOf('\n}\n', at) + 2);
  assert.match(body, /on_entry\(&entry\)/, '每台机器结束要单独回调');
  assert.match(body, /rx\.recv\(/, '按完成顺序收，不等最慢那台');
});

test('重算先推缓存底稿，再逐台更新，最后才写缓存', () => {
  const rs = lib();
  const at = rs.indexOf('fn recompute_sessions(');
  const body = rs.slice(at, rs.indexOf('fn spawn_sessions_sync(', at));
  assert.match(body, /sessions_snapshot_is_empty\(&st\.sessions_snapshot\)/, '按当前快照判冷启动');
  assert.match(body, /if cold \{/, '只有冷启动才推底稿');
  assert.match(body, /publish_snapshot\(app, shared, &base\)/, '底稿走同一条 diff 推送');
  assert.match(body, /collect_sessions_streaming\(/, '逐台拉取');
  assert.match(body, /if !cold \{[\s\S]{0,40}return/, '后台重算不推中间态');
  assert.match(body, /publish_snapshot\(app, shared, &partial\)/, '冷启动每台完成立刻推');
  assert.match(body, /remember_workspaces/, '只在最终快照写缓存');
  assert.ok(body.indexOf('cached_sessions_payload') < body.indexOf('remember_workspaces'), '顺序不能反');
});

test('单台机器有总时限，不会把整轮拖到半分钟', () => {
  const rs = lib();
  assert.match(rs, /const SESSION_MACHINE_BUDGET_MS: u64 = 3000/);
  const at = rs.indexOf('fn collect_server_entry(');
  const body = rs.slice(at, rs.indexOf('\n}\n', at) + 2);
  assert.match(body, /SESSION_MACHINE_BUDGET_MS/);
  assert.match(body, /fetch_sessions\(channel, &base, &pin, timeout_ms\)/);
  assert.match(body, /if remaining == 0 \{[\s\S]{0,60}break/, '预算用完就停，别再开下一条线');
});
