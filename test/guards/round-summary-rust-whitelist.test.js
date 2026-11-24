// 网页模式总结卡与 native 聊天都经 Tauri IPC 流式桥，Rust 侧白名单必须精确放行。
// 这是安全边界：只加精确路径，不放开整个 /__dsh-pocket/native/ 前缀。
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const libRs = readFileSync(`${root}/app/src-tauri/src/lib.rs`, 'utf8');

/** 截出 native_stream_path_allowed 函数体。 */
function whitelistBody() {
  const start = libRs.indexOf('fn native_stream_path_allowed(');
  assert.ok(start >= 0, 'lib.rs 必须有 native_stream_path_allowed');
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

test('IPC 白名单精确放行全部 native 端点，不放开整个 native 前缀', () => {
  const body = whitelistBody();
  for (const path of [
    '/__dsh-pocket/native/stream',
    '/__dsh-pocket/native/capabilities',
    '/__dsh-pocket/native/send',
    '/__dsh-pocket/native/history',
    '/__dsh-pocket/native/cancel',
    '/__dsh-pocket/native/round-summary',
  ]) {
    assert.ok(body.includes(`"${path}"`), `流式桥必须精确放行 ${path}`);
  }
  assert.doesNotMatch(body, /starts_with\("\/__dsh-pocket\/native\/"\)/, '不能把整个 native 前缀放开');
});

test('插件、Kotlin 与 Rust 三侧的摘要端点路径同值', () => {
  const plugin = readFileSync(`${root}/lib/native/round-summary.mjs`, 'utf8');
  const path = plugin.match(/export const NATIVE_ROUND_SUMMARY_PATH = '([^']+)'/)?.[1];
  assert.equal(path, '/__dsh-pocket/native/round-summary', '插件必须声明摘要端点');
  const stream = readFileSync(`${root}/app/src-tauri/android/native/NativeStreamClient.kt`, 'utf8');
  assert.ok(stream.includes(path), 'Kotlin 端点常量同值');
  assert.ok(libRs.includes(path), 'Rust 白名单端点同值');
});
