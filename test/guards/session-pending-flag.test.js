// 守卫：逐台推送的中间快照不能把还没拉到的机器画成「连不上这台电脑」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const lib = () => read('app/src-tauri/src/lib.rs');
const models = () => read('app/src-tauri/android/native/Models.kt');
const drawer = () => read('app/src-tauri/android/native/DrawerView.kt');
const ledger = () => read('app/src-tauri/android/native/SessionLedger.kt');

test('Rust 底稿与中间快照标 pending，最终快照标完成', () => {
  const rs = lib();
  const base = rs.slice(rs.indexOf('fn cached_sessions_payload('));
  assert.match(base.slice(0, 600), /"pending": true/);
  const stream = rs.slice(rs.indexOf('fn collect_sessions_streaming('));
  assert.match(stream.slice(0, 2600), /"pending": false/);
});

test('Kotlin 解析并保留 pending 标记', () => {
  assert.match(models(), /data class SessionSnapshot\([\s\S]{0,160}pending: Boolean = false/);
  const at = models().indexOf('fun parseSessions(raw: String): SessionSnapshot');
  const body = models().slice(at, at + 1400);
  assert.match(body, /pending = Json\.bool\(root, "pending"\)/);
});

test('抽屉在中间态不画离线横幅，最终态照常画', () => {
  const view = drawer();
  assert.match(view, /if \(!server\.online && !pending\) \{/);
  assert.match(view, /offlineBanner\(server\.error/);
});

test('中间态不弹会话提醒', () => {
  const at = ledger().indexOf('fun maybeAlert(next: SessionSnapshot)');
  const body = ledger().slice(at, at + 300);
  assert.match(body, /if \(next\.pending\) return/);
});
