// 网页模式总结卡的取数要经 Tauri IPC 流式桥，Rust 侧白名单必须放行摘要端点。
// 这是安全边界：只加精确路径，不放开整个 /__dsh-pocket/native/ 前缀。
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const libRs = readFileSync(`${root}/app/src-tauri/src/lib.rs`, 'utf8');

/** 截出 agui_path_allowed 函数体。 */
function whitelistBody() {
  const start = libRs.indexOf('fn agui_path_allowed(');
  assert.ok(start >= 0, 'lib.rs 必须有 agui_path_allowed');
  const open = libRs.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < libRs.length; i += 1) {
    if (libRs[i] === '{') depth += 1;
    else if (libRs[i] === '}') {
      depth -= 1;
      if (depth === 0) return libRs.slice(open, i + 1);
    }
  }
  throw new Error('函数没有闭合');
}

test('IPC 白名单放行 round-summary 精确路径，不放开整个 native 前缀', () => {
  const body = whitelistBody();
  assert.match(body, /path\.starts_with\("\/__dsh-pocket\/agui\/"\)/, '保留 AG-UI 前缀放行');
  assert.match(body, /path == "\/__dsh-pocket\/native\/round-summary"/, '摘要端点精确放行');
  assert.doesNotMatch(body, /starts_with\("\/__dsh-pocket\/native\/"\)/, '不能把整个 native 前缀放开');
});

test('网页与 Kotlin 两侧的端点路径与 Rust 白名单同值', () => {
  const shim = readFileSync(`${root}/app/src/ipc-fetch.js`, 'utf8');
  const stream = readFileSync(`${root}/app/src-tauri/android/native/NativeStreamClient.kt`, 'utf8');
  const path = '/__dsh-pocket/native/round-summary';
  assert.ok(shim.includes(path), 'ipc-fetch 白名单端点同值');
  assert.ok(stream.includes(path), 'Kotlin 端点常量同值');
  assert.ok(libRs.includes(path), 'Rust 白名单端点同值');
});
