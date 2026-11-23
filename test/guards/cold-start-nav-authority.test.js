// 权威收敛守卫：navState 要给出显式就绪信号，Kotlin 只认这一份权威。
// 见 docs/方案/2026-11-23-冷启动网络与数据同步链路优化.md §4 阶段 2。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const lib = readFileSync(new URL('../../app/src-tauri/src/lib.rs', import.meta.url), 'utf8');
const shell = nativeSource();

test('shell.navState 导出显式 relayReady，不再让 Null 兼作「未就绪」', () => {
  const at = lib.indexOf('pub(crate) fn nav_state_payload(');
  assert.ok(at > 0, '要找到 nav_state_payload');
  const next = lib.indexOf('\npub(crate) fn ', at + 10);
  const body = lib.slice(at, next > 0 ? next : at + 4000);
  assert.match(body, /relayReady/, 'navState 要有显式就绪布尔，避免 Null 同时表示「无目标」和「未探测」');
});

test('Kotlin 就绪判据来自唯一权威 shell.navState', () => {
  const s = shell.slice(shell.indexOf('override fun lineRelayReady()'));
  const body = s.slice(0, s.indexOf('\n  }'));
  assert.match(body, /callSync\("shell\.navState"\)/, 'lineRelayReady 必须问 Rust 权威，不能只读本地缓存');
  assert.match(body, /relayReady/, '要读显式的就绪字段');
});

test('navAck 仍是异步观测，没被改成阻塞闸门', () => {
  assert.match(shell, /NativeShellBridge\.submit\("shell\.navAck"/, 'navAck 保持 submit 异步回执');
  assert.doesNotMatch(shell, /callSync\("shell\.navAck"\)/, '不许把回执改成同步阻塞');
});
