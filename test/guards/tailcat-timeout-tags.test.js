// Tailcat 连接超时的分级标记守卫（Kotlin vendor 层）。
// 手机连 tc 地址超时只报通用 "Tailcat operation timed out"，无法定位卡在哪一层。
// 四个超时抛点各打唯一标记，且底层标记要能穿过 Attempt.await 替换，进 shell.tailcatStatus 的 error。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const TAILCAT_DIR = 'app/src-tauri/android/tailcat/io/tailcat';

test('TailcatTimeoutException 保留原文案默认值，且接受自定义 message', () => {
  const keys = read(`${TAILCAT_DIR}/Keys.kt`);
  assert.match(
    keys,
    /class TailcatTimeoutException\s*\(\s*message\s*:\s*String\s*=\s*"Tailcat operation timed out"\s*\)/,
    '异常类要带默认 message 的构造函数：既兼容旧调用，又能带分级标记',
  );
  assert.match(keys, /: TailcatException\(message\)/, '自定义 message 要传给父类');
});

test('四个超时抛点各打唯一标记', () => {
  const tailcat = read(`${TAILCAT_DIR}/Tailcat.kt`);
  const derp = read(`${TAILCAT_DIR}/Derp.kt`);

  assert.ok(tailcat.includes('timeout:map-expand'), 'map 展开超时要打标记 timeout:map-expand');
  assert.ok(derp.includes('timeout:derp-ready'), 'DERP 就绪超时要打标记 timeout:derp-ready');
  assert.ok(tailcat.includes('timeout:wg-handshake'), 'WG 握手超时要打标记 timeout:wg-handshake');
  assert.ok(tailcat.includes('timeout:connect-overall'), '整体兜底超时要打标记 timeout:connect-overall');
});

test('Attempt.await 替换异常前透传底层 timeout 标记', () => {
  const tailcat = read(`${TAILCAT_DIR}/Tailcat.kt`);
  // :178 旧代码无条件 throw TailcatTimeoutException()，会吞掉 Derp.kt:78 与 :298 的标记。
  // 新代码要先看 error.message 是否带 timeout: 前缀，带就透传，不带才用兜底标记。
  assert.match(tailcat, /error\?\.message/, '替换前要读底层异常的 message');
  assert.match(tailcat, /startsWith\("timeout:"\)/, '只透传我们自己的 timeout 标记，别把无关异常文案带出去');
  assert.ok(tailcat.includes('connect-overall'), '底层没有标记时用兜底标记');
});
