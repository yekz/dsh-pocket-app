import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// 用户要求：按等级分文件存，点每个等级只显示自己的。
// 三端必须对齐：Rust 双写到各自文件、桥提供按级读取、日志页按级拉并去掉 ALL 按钮。
const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => readFileSync(join(root, p), 'utf8');

const rustLog = read('app/src-tauri/src/native_log.rs');
const bridge = read('app/src-tauri/src/native_bridge.rs');
const logView = read('app/src-tauri/android/native/LogView.kt');

test('Rust 双写到三个等级文件，主文件仍保留全量', () => {
  for (const name of ['pocket-log-info.txt', 'pocket-log-warn.txt', 'pocket-log-error.txt']) {
    assert.ok(rustLog.includes(name), `native_log.rs 要有等级文件 ${name}`);
  }
  assert.match(rustLog, /fn write_level_file/, '要有按等级写文件的函数');
  assert.match(rustLog, /write_level_file\(level, &line\)/, 'log_at 每行都双写到等级文件');
  assert.match(rustLog, /fn dump_level/, '要有按等级读的函数');
  assert.match(rustLog, /pub fn log\(msg/, '无等级 log 入口保留');
});

test('桥提供 shell.logLevel 按级读取', () => {
  assert.match(bridge, /LogLevel,/, 'Method 枚举要有 LogLevel');
  assert.match(bridge, /"shell\.logLevel" => Some\(Method::LogLevel\)/, 'route 要登记 shell.logLevel');
  assert.match(bridge, /Method::LogLevel =>/, 'dispatch 要处理 LogLevel');
  assert.match(bridge, /crate::native_log::dump_level\(/, 'dispatch 调 dump_level');
});

test('日志页去掉 ALL 按钮，点等级重新拉对应文件', () => {
  assert.doesNotMatch(logView, /"ALL"/, '不许再有 ALL 按钮');
  assert.doesNotMatch(logView, /listOf\("ALL"\)/, '按钮清单不许拼 ALL');
  assert.match(logView, /LEVEL_TAGS = listOf\("INFO", "WARN", "ERROR"\)/, '只留三个等级');
  assert.match(logView, /shell\.logLevel/, 'reload 走按级读取');
  assert.match(logView, /setLevelFilter\(tag\)/, '等级按钮直接切到该等级');
});

test('网页错误按钮自动切到 ERROR 等级', () => {
  // 网页错误全部以 error 级上报，停在其他档点它会看不到任何行。
  const i = logView.indexOf('private fun setWebOnly(');
  const body = logView.slice(i, i + 900);
  assert.match(body, /webOnly/, '保留网页错误开关');
  assert.match(body, /levelFilter = "ERROR"/, '打开网页错误时自动切到 ERROR');
  assert.match(body, /reload\(\)/, '切档后重新拉 ERROR 文件');
});
