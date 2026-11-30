// 守卫：冷启动不能把每台电脑的等待串成一条线。
// 逐台并行由 scoped 线程实现，结果仍按地址簿顺序落回；冷启动那一次重算不能被
// 800ms 节流吞掉，否则要等 30 秒兜底轮询才出会话。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const lib = () => read('app/src-tauri/src/lib.rs');
const bridge = () => read('app/src-tauri/src/native_bridge.rs');

test('逐台拉取并行：每台机器一个 scoped 线程，结果按原顺序落回', () => {
  const rs = lib();
  const at = rs.indexOf('fn collect_sessions_streaming(');
  assert.ok(at >= 0, '找不到流式聚合函数');
  const body = rs.slice(at, rs.indexOf('\n}\n', at) + 2);
  assert.match(body, /std::thread::scope\(\|scope\|/);
  assert.match(body, /scope\.spawn\(move \|\|/);
  assert.match(body, /let tx = tx\.clone\(\)/, '每台机器一个发送端');
  assert.match(body, /slots\[index\] = Some\(entry\)/, '按地址簿序号写回，顺序不能乱');
  assert.match(body, /collect_server_entry\(server, status, holds, lan_capable, cached, now, on_progress\)/);
});

test('每台机器内部仍按内网优先顺序试，不并行两条线', () => {
  const rs = lib();
  const at = rs.indexOf('fn collect_server_entry(');
  assert.ok(at >= 0, '找不到单机拉取函数');
  const body = rs.slice(at, rs.indexOf('\n}\n', at) + 2);
  assert.match(body, /for \(index, \(channel, base, pin\)\) in candidates\.into_iter\(\)\.enumerate\(\)/);
  assert.match(body, /Ok\(snapshot\) => \{[\s\S]{0,200}return \(/, '一条线拉到就返回，不能两条一起打');
  assert.match(body, /session_read_progress\(server, channel, index \+ 1, total\)/, '进度仍按线序号推');
});

test('冷启动空快照只强制重算一次，其余仍走 800ms 节流', () => {
  const rs = bridge();
  assert.match(rs, /static SESSIONS_COLD_DONE: AtomicBool/);
  const at = rs.indexOf('Method::Sessions =>');
  assert.ok(at >= 0, '找不到 shell.sessions 分支');
  const body = rs.slice(at, rs.indexOf('Method::Archive =>', at));
  assert.match(body, /claim_cold_sessions\(cold_empty, server_count, &SESSIONS_COLD_DONE\)/);
  const helper = rs.slice(rs.indexOf('pub(crate) fn claim_cold_sessions('));
  assert.match(helper, /compare_exchange\(false, true/);
  assert.match(body, /std::thread::spawn\(job\)/, '冷启动那一轮必须立刻重算');
  assert.match(body, /spawn_throttled\(&SESSIONS_AT, 800, job\)/, '后续刷新仍要节流');
});
