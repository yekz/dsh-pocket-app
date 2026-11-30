// 代理访问日志只记 pathname：App 每个请求都带 ?token=<PIN>，
// 日志行直接插 req.url 会把 PIN 写进 pocket 日志。
//
// 行为用例在 test/proxy-log-redaction.test.js（钉住两条已知日志点）；
// 本守卫扫源码，拦以后新增日志行又把 req.url 原文插回去。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../../lib/proxy.mjs', import.meta.url), 'utf8');

test('代理日志行不直接插 req.url 原文', () => {
  const offenders = src.split('\n')
    .map((line, index) => ({ line: line.trim(), no: index + 1 }))
    .filter(({ line }) => /log\?\./.test(line) && /\$\{\s*req\.url\s*\}/.test(line));
  assert.deepEqual(offenders, [],
    `这些日志行直接插 req.url，query 里的 PIN 会落日志：${JSON.stringify(offenders)}`);
});

test('日志里的请求目标走 logPath（只取 pathname）', () => {
  assert.match(src, /function logPath\(rawUrl\)/, 'logPath 只取 pathname 的实现必须存在');
  const uses = [...src.matchAll(/logPath\(req\.url\)/g)].length;
  assert.ok(uses >= 2, `两条访问日志都必须走 logPath，实际 ${uses} 处`);
});
