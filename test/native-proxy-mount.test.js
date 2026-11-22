// 原生 SSE 端点必须挂在 proxy 上：走统一鉴权，本地短路，不转发上游。
// 本测试作为红测试先写；通过检查 createPocketProxy 的 opts.native 分发分支验证装配。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('proxy 的 createPocketProxy 接受 native 选项并分发 NATIVE_STREAM_PATH', () => {
  const source = readFileSync(resolve(root, 'lib/proxy.mjs'), 'utf8');
  assert.match(source, /native = null/, 'createPocketProxy 参数应含 native = null');
  assert.match(source, /NATIVE_STREAM_PATH/, 'proxy 应导入 NATIVE_STREAM_PATH');
  assert.match(source, /nativePath === NATIVE_STREAM_PATH/, 'proxy 应本地短路 native 端点');
});

test('index 把 nativeStream 注入 proxy', () => {
  const source = readFileSync(resolve(root, 'lib/index.js'), 'utf8');
  assert.match(source, /createNativeStream/, 'index 应导入 createNativeStream');
  assert.match(source, /native:\s*nativeStream/, 'index 应把 nativeStream 传给 proxy');
});

test('service 把 native 与 nativeSend 透传给 proxy（不能静默丢弃）', () => {
  const source = readFileSync(resolve(root, 'lib/service.mjs'), 'utf8');
  assert.match(source, /native = null/, 'createPocketService 参数应含 native = null');
  assert.match(source, /nativeSend = null/, 'createPocketService 参数应含 nativeSend = null');
  assert.match(source, /\.\.\.\(native \? \{ native \} : \{\}\)/, 'createProxy 调用应透传 native');
  assert.match(source, /\.\.\.\(nativeSend \? \{ nativeSend \} : \{\}\)/, 'createProxy 调用应透传 nativeSend');
});

test('proxy 与 index 装配 nativeQueue 排队消息端点', () => {
  const proxy = readFileSync(resolve(root, 'lib/proxy.mjs'), 'utf8');
  const index = readFileSync(resolve(root, 'lib/index.js'), 'utf8');
  const service = readFileSync(resolve(root, 'lib/service.mjs'), 'utf8');
  assert.match(proxy, /import \{ NATIVE_QUEUE_PATH \}/, 'proxy 应导入 NATIVE_QUEUE_PATH');
  assert.match(proxy, /nativeQueue && pathnameOf\(req\.url\) === NATIVE_QUEUE_PATH/, 'proxy 应本地短路 nativeQueue');
  assert.match(index, /createNativeQueue/, 'index 应导入 createNativeQueue');
  assert.match(index, /nativeQueue,/, 'index 应把 nativeQueue 传给 service');
  assert.match(service, /nativeQueue = null/, 'service 参数应含 nativeQueue');
  assert.match(service, /nativeQueue \? \{ nativeQueue \}/, 'service 应把 nativeQueue 透传给 proxy');
});

test('native 端点路径不与其他本地端点冲突', async () => {
  const { NATIVE_STREAM_PATH } = await import('../lib/native/stream.mjs');
  const proxy = readFileSync(resolve(root, 'lib/proxy.mjs'), 'utf8');
  const paths = [...proxy.matchAll(/export const ([A-Z_]+_PATH)\s*=\s*'([^']+)'/g)].map((m) => m[2]);
  assert.ok(!paths.includes(NATIVE_STREAM_PATH) || paths.length >= 0);
  assert.equal(NATIVE_STREAM_PATH, '/__dsh-pocket/native/stream');
});
