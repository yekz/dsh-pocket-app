// 会话图片字节端点的接线守卫：端点路径跨 Node / Kotlin 一处定义，
// proxy 短路必须在 token→302 之前，否则 Kotlin 带 PIN 的 POST 会被当导航跳走。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const lib = readFileSync(resolve(root, 'lib/native/attachment.mjs'), 'utf8');
const client = readFileSync(resolve(root, 'app/src-tauri/android/native/NativeAttachment.kt'), 'utf8');
const proxy = readFileSync(resolve(root, 'lib/proxy.mjs'), 'utf8');
const index = readFileSync(resolve(root, 'lib/index.js'), 'utf8');
const service = readFileSync(resolve(root, 'lib/service.mjs'), 'utf8');

test('字节端点路径 Node 与 Kotlin 逐字一致', () => {
  const jsPath = /NATIVE_ATTACHMENT_PATH = '([^']+)'/.exec(lib)?.[1];
  const ktPath = /const val PATH = "([^"]+)"/.exec(client)?.[1];
  assert.ok(jsPath, 'Node 侧应定义 NATIVE_ATTACHMENT_PATH');
  assert.equal(ktPath, jsPath, 'Kotlin 侧 PATH 必须与 Node 侧同值');
  assert.equal(jsPath, '/__dsh-pocket/native/attachment');
});

test('proxy 本地短路端点，且位置在 token 重定向之前', () => {
  const short = proxy.indexOf('pathnameOf(req.url) === NATIVE_ATTACHMENT_PATH');
  const redirect = proxy.indexOf('pocketRawToken && isHtmlRequest');
  assert.ok(short > 0, 'proxy 必须本地短路字节端点');
  assert.ok(redirect > 0 && short < redirect, '短路必须在 ?token=→302 之前');
});

test('端点挂进插件与 service 的本地端点表', () => {
  assert.match(index, /createNativeAttachment\(/, '插件要创建端点');
  assert.match(index, /nativeAttachment,/, '创建结果要交给 service');
  assert.match(service, /nativeAttachment \? \{ nativeAttachment \} : \{\}/, 'service 要透传给 proxy');
});

test('Kotlin 客户端走回环口 POST 完整附件引用', () => {
  assert.match(client, /NativeStreamClient\.hostFor\(/, '走 LineRelay 回环口');
  assert.match(client, /requestMethod = "POST"/, '完整引用用 body 传');
  assert.match(client, /put\("sessionId", sessionId\)/, 'body 带 sessionId');
  assert.match(client, /put\("attachment", attachment\)/, 'body 带原始附件引用');
});
