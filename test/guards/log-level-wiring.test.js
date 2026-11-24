import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const exists = (rel) => existsSync(new URL(`../../${rel}`, import.meta.url));

// 日志分级链路原本是 ipc-fetch 发分级日志 → chat.jsx 经 PocketUI 桥上报 →
// MainActivity → shell.logWrite → native_bridge → native_log。前两段随 React
// 聊天页删除；Kotlin 桥与 Rust 落盘仍在跑，下面钉住这两段不被误删。

test('JS 侧日志桥文件已删除', () => {
  assert.equal(exists('app/src/ipc-fetch.js'), false, 'ipc-fetch.js 不应存在');
  assert.equal(exists('app/src/chat.jsx'), false, 'chat.jsx 不应存在');
});

test('主进程不再引用已删除的日志桥模块', () => {
  const main = read('app/src/main.js');
  for (const name of ['ipc-fetch.js', 'chat.jsx', 'capabilities.js']) {
    assert.doesNotMatch(main, new RegExp(name.replace('.', '\\.')), `main.js 不得再引用 ${name}`);
  }
  assert.doesNotMatch(main, /logToNative/, '不得再组装 JS 分级日志回调');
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
