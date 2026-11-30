// 守卫：0.3.271 上仍会等 30 秒、两台机器共用一条进度的两个修复不能被拆掉。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const bridge = () => read('app/src-tauri/src/native_bridge.rs');
const lib = () => read('app/src-tauri/src/lib.rs');
const shell = () => read('app/src-tauri/android/native/NativeShell.kt');
const actions = () => read('app/src-tauri/android/native/ShellActions.kt');
const drawer = () => read('app/src-tauri/android/native/DrawerView.kt');

test('桥里按地址簿台数决定冷启动名额', () => {
  const rs = bridge();
  const at = rs.indexOf('Method::Sessions =>');
  const body = rs.slice(at, rs.indexOf('Method::Archive =>', at));
  assert.match(body, /claim_cold_sessions\(cold_empty, server_count, &SESSIONS_COLD_DONE\)/);
  assert.match(body, /server_count/, '地址簿没就位不能消耗名额');
});

test('取会话快照前先做有界 DNS 解析', () => {
  const rs = lib();
  const at = rs.indexOf('fn fetch_sessions(');
  assert.ok(at >= 0, '找不到会话取数函数');
  const body = rs.slice(at, rs.indexOf('\n}\n', at) + 2);
  assert.match(body, /resolve_bounded\(&host, port, timeout_ms\.min\(PROBE_TIMEOUT_DNS_MS\)\)/);
  assert.match(body, /域名解析超时/, '解析失败要给可见原因');
});

test('Kotlin 按机器 id 取进度，不再共用第一条', () => {
  assert.match(actions(), /fun sessionsNoteFor\(id: String\): String/);
  const sh = shell();
  assert.match(sh, /private val readingStart = HashMap<String, Long>\(\)/);
  assert.match(sh, /override fun sessionsNoteFor\(id: String\): String/);
  const at = sh.indexOf('override fun sessionsNoteFor(');
  const body = sh.slice(at, at + 900);
  assert.match(body, /reading\[id\]/, '按机器 id 取那台机器的进度');
  assert.match(body, /readingStart\[r\?\.id \?: id\]/, '每台机器自己的起点');
  assert.doesNotMatch(body, /reading\.values\.firstOrNull/);
});

test('抽屉骨架行带机器 id，秒级刷新按 id 取文案', () => {
  const view = drawer();
  assert.match(view, /pendingServer\(machine\.id, machine\.name\.ifBlank/);
  assert.match(view, /private fun pendingServer\(id: String, name: String/);
  assert.match(view, /shell\.sessionsNoteFor\(id\)/);
  assert.match(view, /pendingNotes\.forEach \{ \(view, id\) -> view\.text = text\(id\) \}/);
});
