// WebView 复核回写守卫（H4 + H8）：
//   H4 —— WebView 复核不只改 JS 卡片，还回写 Rust status + 心跳，让面板与卡片一致；
//         回写命令必须走字段白名单 + id 校验 + 序号仲裁，不开放全量替换。
//   H8 —— 复核签名带上 ms，60s TTL 内延迟变了也要重探。
// 这是源码文本守卫：app/ 下没有独立 test 框架，用 node --test 断言接线存在。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const rust = read('app/src-tauri/src/lib.rs');
const main = read('app/src/main.js');

test('Rust 定义了回写命令并注册进 generate_handler', () => {
  assert.match(rust, /#\[tauri::command\]\s*fn apply_webview_probe\b/, '要有 apply_webview_probe 命令');
  const handlers = rust.slice(rust.indexOf('generate_handler!['));
  assert.match(handlers.slice(0, handlers.indexOf('])')), /apply_webview_probe/, '命令要注册进 generate_handler');
});

test('回写命令用字段白名单，不接受任意 HashMap 全量替换', () => {
  assert.match(rust, /struct ProbeStatusPatch\b/, '要有白名单结构，不开放全量替换 status');
  assert.match(rust, /fn apply_webview_fallback\b/, '要有独立回写逻辑供测试');
});

test('回写走序号仲裁并记心跳，非法 id 返回 Err', () => {
  const body = rust.slice(rust.indexOf('fn apply_webview_fallback'), rust.indexOf('/// WebView 侧 fetch 复核'));
  assert.match(body, /reserve_probe_seq/, '回写要领号参与 H7 仲裁');
  assert.match(body, /store_probe/, '回写要走 store_probe 记心跳');
  assert.match(body, /return Err/, 'id 不存在要返回 Err');
});

test('main.js 在 WebView 复核成功后调用回写命令', () => {
  assert.match(main, /invoke\('apply_webview_probe'/, '复核成功后要调 apply_webview_probe 回写');
});

test('回写调用带错误处理，invoke 失败只记日志不影响卡片', () => {
  const call = main.slice(main.indexOf("invoke('apply_webview_probe'"));
  assert.match(call.slice(0, 400), /catch/, '回写失败要 catch，不能影响卡片显示');
});

test('复核签名包含 ms，TTL 内延迟变化触发重探（H8）', () => {
  // key 模板必须含 lanMs / wanMs / ms，否则备注不变时 60s 内质量变化不重探。
  const keyLine = main.split('\n').find((l) => l.includes('const key =') && l.includes('st.channel'));
  assert.ok(keyLine, '要找到复核 key 模板');
  for (const field of ['st.lanMs', 'st.wanMs', 'st.ms']) {
    assert.ok(keyLine.includes(field), `签名 key 必须含 ${field}`);
  }
});
