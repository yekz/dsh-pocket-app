import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

// 日志分级全链路：ipc-fetch 发分级日志 → chat.jsx 经 PocketUI 桥上报 →
// MainActivity UiBridge.logWrite → shell.logWrite → native_bridge LogWrite → native_log。
// 任一层漏接，真机上「点了发送没回复」就又变成静默故障。钉在守卫里。

test('ipc-fetch 的 log 回调是 (level, message) 双参', () => {
  const js = read('app/src/ipc-fetch.js');
  assert.match(js, /emit\('error'/, '空 id / invoke 失败走 error');
  assert.match(js, /emit\('info'/, '请求与返回节点走 info');
  assert.match(js, /level === 'error' \? console\.error/, '降级 console 也按等级分方法');
});

test('chat.jsx 把 ipc-fetch 日志经 PocketUI.logWrite 上报原生', () => {
  const chat = read('app/src/chat.jsx');
  assert.match(chat, /log:\s*logToNative/, 'createIpcFetch 要注入 log 回调');
  assert.match(chat, /logToNative[\s\S]{0,200}PocketUI\?\.logWrite\?\.\(/,
    '回调经 PocketUI.logWrite(level, message) 上报');
});

test('MainActivity 桥有 logWrite → shell.logWrite', () => {
  const patch = read('tools/patch-android-gradle.mjs');
  assert.match(patch, /fun logWrite\(level: String, message: String\)/,
    'MainActivity 要有 logWrite JS 桥');
  assert.match(patch, /submit\("shell\.logWrite", body\)/,
    '桥要把日志提交给 shell.logWrite');
  assert.match(patch, /import com\.yekz\.dshpocket\.native\.NativeShellBridge/,
    '模板要引入 NativeShellBridge');
});

test('native_bridge 把 shell.logWrite 分发到 native_log', () => {
  const bridge = read('app/src-tauri/src/native_bridge.rs');
  const log = read('app/src-tauri/src/native_log.rs');
  assert.match(bridge, /"shell\.logWrite" => Some\(Method::LogWrite\)/, 'route 要认 shell.logWrite');
  // 实现在 log_write() 里，两处调用点共用它：不依赖壳上下文（冷启动时 CTX 还没装好），
  // 分发臂只转手。
  assert.match(bridge, /Method::LogWrite => log_write\(params\)/, '分发臂转给 log_write');
  assert.match(bridge, /fn log_write\(params: &str\) -> String \{[\s\S]{0,400}log_at\(level, message\)/,
    'log_write 要写进 native_log 且带等级');
  assert.match(log, /pub fn log_at\(level: Level/, 'native_log 要有分级写入口');
  assert.match(log, /pub enum Level/, '等级枚举存在');
});
