// 退役的 Tauri IPC 流式桥不得回流。原生侧已改走 JNI / LineRelay 直连，
// 旧桥一旦被重新注册，就会多出一条无调用方的监听面。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const rust = readFileSync(new URL('../../app/src-tauri/src/lib.rs', import.meta.url), 'utf8');

test('退役的 pocket_fetch_stream 流式桥不再注册，也不再切片推送', () => {
  assert.doesNotMatch(rust, /fn pocket_fetch_stream\(/, '流式桥命令已删除');
  assert.doesNotMatch(rust, /^\s*pocket_fetch_stream\s*,/m, '不得重新登记进 invoke_handler');
  assert.doesNotMatch(rust, /\.chunks\(MAX_CHANNEL_CHUNK\)/, '命令已删，切片调用不应残留');
});
