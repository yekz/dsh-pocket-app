// mode-switch-session 守卫：网页模式新建会话后切回原生，壳必须认下网页的会话 id。
//
// 网页新建会话不经 shell 的 open_session_js，currentSessionId 可能停在旧值；
// 若不先同步，原生聊天页拿旧 id 发消息会收到宿主 `session not found`（HTTP 502）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SHELL = readFileSync(resolve(ROOT, 'app/src-tauri/android/native/NativeShell.kt'), 'utf8');

test('切回原生前把网页读到的会话 id 同步进壳', () => {
  const at = SHELL.indexOf('override fun toggleViewMode()');
  assert.ok(at !== -1, 'NativeShell.kt 必须有 toggleViewMode()');
  const body = SHELL.slice(at, at + 1400);
  assert.ok(body.includes('next == "native"'), '要覆盖切回原生的分支');
  assert.ok(
    body.includes('notePageSession(sid)'),
    '切回原生必须先同步网页会话 id，否则聊天页拿旧 id 发消息会 502',
  );
  const syncAt = body.indexOf('notePageSession(sid)');
  const writeAt = body.indexOf('writeViewMode(next, sid)');
  assert.ok(
    syncAt !== -1 && writeAt !== -1 && syncAt < writeAt,
    '会话 id 同步必须发生在写模式之前',
  );
});