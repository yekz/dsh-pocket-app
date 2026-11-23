// P2-11 单向数据流契约：导航正确性由「同步拉取权威」保障，nav 事件 + navAck 只作观测。
// 防止后人误把 navAck 当闸门，在那里加阻塞逻辑，重新引入白屏 / 503 / 点A开B 时序 bug。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const read211 = (p) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8');
const relay211 = read211('app/src-tauri/android/native/LineRelay.kt');
const shell211 = nativeSource();
const rust211 = read211('app/src-tauri/src/lib.rs');

test('导航首请求同步拉取权威目标（单向数据流，不依赖异步事件时序）', () => {
  assert.match(relay211, /callSync\("shell\.navState"\)/, '导航目标必须同步从权威拉取');
  assert.match(relay211, /val t = if \(nav\) refreshTarget\(\) else currentTarget\(\)/,
    '导航首请求要刷新目标，资源请求才用缓存');
});

test('NavTarget 权威只有一个写入点（set_nav_target）', () => {
  const writes = (rust211.match(/st\.nav_target = Some\(/g) || []).length;
  assert.equal(writes, 1, '权威写入点应唯一，实际 ' + writes + ' 处');
});

test('navAck 是异步观测信号，不是阻塞导航的闸门', () => {
  assert.match(shell211, /NativeShellBridge\.submit\("shell\.navAck"/,
    '回执必须走异步 submit，同步等待会拖慢点击');
  assert.match(rust211, /if seq >= st\.nav_acked_seq \{/, '回执只接受不倒退的 seq');
});

test('换目标后延后断旧连接的语义仍在（导航不会连到上一台）', () => {
  assert.match(shell211, /if \(instance\.setTarget\(relay\.toString\(\)\)\) LineRelay\.scheduleDropAfterNav\(\)/,
    '只有 setTarget 成功才登记延后断连，避免过渡页复用旧连接拿到空字节');
});
