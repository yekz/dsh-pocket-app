// AG-UI Rust 桥的 Channel 推送块大小守卫。
//
// Tauri 2 的 Channel 对载荷按大小分流：<1024 字节走 eval 直注（ArrayBuffer），
// >=1024 字节走 fetch 通道 plugin:__TAURI_CHANNEL__|fetch。真机上（MuMu / Android
// WebView 本地页）大块载荷经 fetch 通道全部丢失：后端读完 12670 字节，前端只拿到
// 195 字节（retry 13 + 小事件 182），11270 字节的 MESSAGES_SNAPSHOT 快照整段被吞。
// 因此 Rust 桥必须在 send 前把每次 read 的字节切成 <1024 的小块，强制走 eval 通道。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const rust = readFileSync(new URL('../../app/src-tauri/src/lib.rs', import.meta.url), 'utf8');

test('AG-UI Rust 桥按 <1024 字节切块推送，避免 Channel fetch 通道丢数据', () => {
  const m = rust.match(/const MAX_CHANNEL_CHUNK:\s*usize\s*=\s*(\d+)/);
  assert.ok(m, 'lib.rs 应定义 MAX_CHANNEL_CHUNK 常量');
  const size = Number(m[1]);
  assert.ok(size > 0, `切片大小 ${size} 必须为正`);
  assert.ok(size < 1024, `切片大小 ${size} 必须小于 Tauri MAX_RAW_DIRECT_EXECUTE_THRESHOLD=1024`);
  assert.match(
    rust,
    /\.chunks\(MAX_CHANNEL_CHUNK\)/,
    'pocket_fetch_stream 的 send 前必须按 MAX_CHANNEL_CHUNK 切片'
  );
});
