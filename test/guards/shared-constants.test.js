// 跨模块共享常量的单定义守卫：nodekey 格式、原生图片字节上限、SSE 心跳。
// 这些常量当前值相同但各写一份，改一处不会红（审计 P3）。
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { NODEKEY_RE, NATIVE_IMAGE_BASE64_MAX, SSE_HEARTBEAT_MS } from '../../lib/protocol-constants.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (p) => readFileSync(`${root}/${p}`, 'utf8');

test('nodekey 正则只有一个定义处，三个消费方都引用它', () => {
  assert.equal(NODEKEY_RE.test('nodekey:' + 'a'.repeat(64)), true);
  assert.equal(NODEKEY_RE.test('nodekey:' + 'A'.repeat(64)), false);
  for (const p of ['lib/tailcat-host.mjs', 'lib/tailcat-session.mjs', 'lib/tailcat-enroll-endpoint.mjs', 'lib/web-rpc.js']) {
    const src = read(p);
    assert.doesNotMatch(src, /nodekey:\[0-9a-f\]\{64\}/, `${p} 不应再自带 nodekey 正则字面量`);
    assert.match(src, /NODEKEY_RE/, `${p} 应引用共享常量`);
  }
});

test('原生图片 base64 上限只有一个定义处，三个端点复用', () => {
  assert.equal(NATIVE_IMAGE_BASE64_MAX, 4 * 1024 * 1024);
  for (const p of ['lib/native/send.mjs', 'lib/native/attachment.mjs', 'lib/native/queue.mjs']) {
    const src = read(p);
    assert.doesNotMatch(src, /=\s*4\s*\*\s*1024\s*\*\s*1024/, `${p} 不应再写死 4 MB`);
    assert.match(src, /NATIVE_IMAGE_BASE64_MAX/, `${p} 应引用共享常量`);
  }
});

test('SSE 心跳只有一个定义处，artifacts 与 sessions 复用', () => {
  assert.equal(SSE_HEARTBEAT_MS, 20000);
  for (const p of ['lib/artifacts.mjs', 'lib/sessions.mjs']) {
    const src = read(p);
    assert.doesNotMatch(src, /HEARTBEAT_MS\s*=\s*20000/, `${p} 不应再写死 20 s`);
    assert.match(src, /SSE_HEARTBEAT_MS/, `${p} 应引用共享常量`);
  }
});
