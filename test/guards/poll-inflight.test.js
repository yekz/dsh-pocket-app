// 慢链路轮询在途门（先红）。
// 真机日志：shell.live 每条约 30s、约 10 条并发；2.5s 的 stats/queue/card 也堆在隧道里。
// 上一轮没回来就必须跳过，并留一条超时兜底，防止回包丢失后永久停摆。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const controller = read('app/src-tauri/android/native/ChatSessionController.kt');
const view = read('app/src-tauri/android/native/NativeChatView.kt');
const shell = read('app/src-tauri/android/native/NativeShell.kt');
const rust = read('app/src-tauri/src/lib.rs');

test('三个轮询有在途门与超时兜底', () => {
  assert.match(controller, /pollInFlight/, '控制器要有在途标记');
  assert.match(controller, /POLL_TIMEOUT_MS/, '超时后必须释放，避免回包丢失永久停摆');
  assert.match(controller, /pollDone/, '回包到达后要提前释放，不压着下一轮');
});

test('原生聊天页在回调里释放轮询门', () => {
  assert.match(view, /pollDone\(/, 'stats/queue/card 的回包回调要释放对应的门');
});

test('底栏计数轮询也有在途门', () => {
  assert.match(shell, /liveInFlight/, 'refreshLive 每 3 秒一次，慢链路上必须防堆叠');
});

test('探针与会话取数超时放宽到慢链路可用', () => {
  assert.match(rust, /PROBE_TIMEOUT_WAN_MS:\s*u64\s*=\s*3000/, 'WAN 探针 3 秒');
  assert.match(rust, /SESSIONS_TIMEOUT_MS:\s*u64\s*=\s*5000/, '会话取数 5 秒');
});
