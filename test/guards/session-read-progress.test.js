// 守卫：抽屉里的「正在读取会话」必须是真进度，不是写死的失败文案。
// 进度从 Rust 逐线拉取时发出，Kotlin 按机器聚合后按秒刷新。
// 三处任何一处拆掉，真机上都只会回到「这次没有取到会话（点 ↻ 重试）」那种假失败。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const lib = () => read('app/src-tauri/src/lib.rs');
const sink = () => read('app/src-tauri/android/native/NativeShellSink.kt');
const event = () => read('app/src-tauri/android/native/ShellEvent.kt');
const models = () => read('app/src-tauri/android/native/Models.kt');
const shell = () => read('app/src-tauri/android/native/NativeShell.kt');
const drawer = () => read('app/src-tauri/android/native/DrawerView.kt');

test('Rust 带回调聚合，普通 collect_sessions 仍不发副作用', () => {
  const rs = lib();
  assert.match(rs, /fn collect_sessions_with\(\s*shared: &Shared,\s*on_progress: impl Fn\(&serde_json::Value\) \+ Sync,\s*\)/);
  assert.match(rs, /fn collect_sessions\(shared: &Shared\) -> serde_json::Value \{\s*\n\s*collect_sessions_with\(shared, \|_\| \{\}\)/);
});

test('每条线拉取前后都发进度，重算把进度推给原生壳', () => {
  const rs = lib();
  const at = rs.indexOf('fn collect_server_entry(');
  assert.ok(at >= 0, '找不到单机拉取函数');
  const body = rs.slice(at, rs.indexOf('\n}\n', at) + 2);
  assert.match(body, /session_read_progress\(server, channel, index \+ 1, total\)/);
  assert.match(body, /"phase": "done"/, '一台机器拉完要发完成帧');
  assert.match(rs, /\|ev\| native_bridge::push_event\("sessionsProgress", ev\)/);
});

test('进度帧带机器名、线路名与序号', () => {
  const rs = lib();
  const at = rs.indexOf('fn session_read_progress(');
  assert.ok(at >= 0, '找不到进度帧构造函数');
  const fn = rs.slice(at, rs.indexOf('\n}\n', at) + 2);
  for (const key of ['id', 'name', 'channel', 'label', 'index', 'total', 'phase']) {
    assert.match(fn, new RegExp(`"${key}"`), `进度帧缺字段 ${key}`);
  }
});

test('Kotlin 事件链接住 sessionsProgress', () => {
  assert.match(sink(), /KIND_SESSIONS_PROGRESS = "sessionsProgress"/);
  assert.match(event(), /NativeShellSink\.KIND_SESSIONS_PROGRESS ->/);
  assert.match(event(), /ShellEvent\.SessionsProgress\(row\)/);
  assert.match(event(), /data class SessionsProgress\(val row: SessionReadProgress\)/);
  assert.match(models(), /fun parseReadProgress\(raw: String\): SessionReadProgress\?/);
  assert.match(shell(), /private val reading = LinkedHashMap<String, SessionReadProgress>\(\)/);
  assert.match(shell(), /is ShellEvent\.SessionsProgress -> applyReadProgress\(event\.row\)/);
});

test('等待文案显示机器、线路与秒数，不再承诺点击重试', () => {
  const sh = shell();
  const at = sh.indexOf('override fun sessionsNoteFor(');
  assert.ok(at >= 0, '进度文案必须按机器 id 现算');
  const note = sh.slice(at, sh.indexOf('\n\n', at));
  assert.match(note, /正在读取/);
  assert.match(note, /\$\{sec\} 秒/);
  assert.match(note, /r\.label/);
  assert.doesNotMatch(sh, /点 ↻ 重试/);
});

test('抽屉每秒重写等待文案，不重画整棵列表', () => {
  const view = drawer();
  assert.match(view, /private val pendingNotes = ArrayList<Pair<TextView, String>>\(\)/);
  assert.match(view, /private val noteTicker = object : Runnable/);
  assert.match(view, /pendingNotes\.forEach \{ \(view, id\) -> view\.text = text\(id\) \}/);
  assert.match(view, /postDelayed\(this, NOTE_TICK_MS\)/);
  assert.match(view, /const val NOTE_TICK_MS = 1000L/);
});
