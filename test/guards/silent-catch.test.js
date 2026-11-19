import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// 业务路径的空 catch 必须留下 WARN，否则线上失败无声，只能靠猜。
// 清理 / 兜底类的空 catch（close()、日志写入自身）保持静默：
// 它们存在的目的就是「失败也不能把 App 带走」，再写日志等于自我递归。
const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => {
  try {
    return readFileSync(join(root, p), 'utf8');
  } catch {
    return '';
  }
};

const notify = read('app/src-tauri/android/native/NotifyStatus.kt');
const relay = read('app/src-tauri/android/native/LineRelay.kt');

test('安全启动的兜底失败写 WARN，不再空 catch', () => {
  const safeStart = notify.slice(notify.indexOf('private fun safeStart('));
  assert.match(safeStart, /catch \(ignored: Throwable\)/, '保留内层 catch');
  assert.doesNotMatch(safeStart, /catch \(ignored: Throwable\) \{\s*\}/, '内层 catch 不许再空');
  assert.match(safeStart, /noteWarn/, '跳转与兜底都失败要写 WARN');
});

test('LineRelay 提供 noteWarn 通道，走日志写入写 warn 等级', () => {
  assert.match(relay, /fun noteWarn\(message: String\)/, '要有 noteWarn 函数');
  const i = relay.indexOf('fun noteWarn(message: String) {');
  const body = relay.slice(i, i + 400);
  assert.match(body, /"shell\.logWrite"/, '走日志写入通道，进诊断日志流');
  assert.match(body, /warn/, '等级是 warn');
  assert.match(body, /catch \(_: Throwable\) \{\s*\}/, '写日志自身失败仍静默兜底，不递归');
});

test('中继彻底起不来写 WARN', () => {
  const i = relay.indexOf('ServerSocket(0, 64, bindAddr)');
  assert.ok(i > 0, '要有绑随机口的分支');
  assert.match(relay.slice(i, i + 240), /noteWarn/, '固定口和随机口都绑不上时写 WARN');
});

test('RelayInstance 转发 noteWarn，类内调用才编译得过', () => {
  // noteWarn 定义在 LineRelay object 里，RelayInstance 是非嵌套类，
  // 必须像 note 那样有一行实例内转发，否则类里的调用点编译报 Unresolved reference。
  assert.match(relay, /private fun noteWarn\(message: String\) = LineRelay\.noteWarn\(message\)/,
    'RelayInstance 需要 noteWarn 的实例内转发');
});

test('清理类空 catch 保持静默', () => {
  assert.match(relay, /try \{ s\.close\(\) \} catch \(_: Throwable\) \{\}/, 'socket 清理的空 catch 保留');
});
