// ADR-003 类二 JSON 响应助手守卫。
// 类一（lib/http-json.mjs 的 sendJson）不写 content-length；类二仍保持独立：
// credits-routes 的 json 与 tailcat-enroll-endpoint 的 send 额外写字节长度，
// 后者还有 res.destroy() 写失败回退。本守卫钉住这些语义，防止被误迁到 sendJson。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (p) => readFileSync(`${root}/${p}`, 'utf8');

const CREDITS = 'lib/credits-routes.mjs';
const ENROLL = 'lib/tailcat-enroll-endpoint.mjs';

/** 取指定文件里具名 function 的函数体；取不到就返回空串，让断言给出中文失败信息。 */
function helperBody(file, name) {
  const src = read(file);
  const marker = `function ${name}(`;
  const at = src.indexOf(marker);
  if (at < 0) return '';
  const start = src.indexOf('{', at + marker.length);
  if (start < 0) return '';
  let depth = 0;
  for (let i = start; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start + 1, i);
    }
  }
  return '';
}

test('credits-routes 的 json 助手写 content-length 响应头', () => {
  const body = helperBody(CREDITS, 'json');
  assert.ok(body, `${CREDITS} 的 json 助手必须有可检查的函数体`);
  assert.ok(body.includes("'content-length'"), 'json 助手必须在响应头写 content-length');
});

test('credits-routes 的 json 助手用 Buffer.byteLength 计算字节长度', () => {
  const body = helperBody(CREDITS, 'json');
  assert.ok(body, `${CREDITS} 的 json 助手必须有可检查的函数体`);
  assert.ok(body.includes('Buffer.byteLength'), 'json 助手必须用 Buffer.byteLength 算字节长度，不能用字符串长度');
});

test('tailcat-enroll 的 send 助手写 content-length 响应头', () => {
  const body = helperBody(ENROLL, 'send');
  assert.ok(body, `${ENROLL} 的 send 助手必须有可检查的函数体`);
  assert.ok(body.includes("'content-length'"), 'send 助手必须在响应头写 content-length');
});

test('tailcat-enroll 的 send 助手用 Buffer.byteLength 计算字节长度', () => {
  const body = helperBody(ENROLL, 'send');
  assert.ok(body, `${ENROLL} 的 send 助手必须有可检查的函数体`);
  assert.ok(body.includes('Buffer.byteLength'), 'send 助手必须用 Buffer.byteLength 算字节长度，不能用字符串长度');
});

test('tailcat-enroll 的 send 助手写失败时调 res.destroy() 回退', () => {
  const body = helperBody(ENROLL, 'send');
  assert.ok(body, `${ENROLL} 的 send 助手必须有可检查的函数体`);
  assert.match(body, /res\.destroy\(\)/, 'send 助手必须在写失败时调 res.destroy() 断开连接');
});

test('类二 JSON 助手文件都不得 import http-json.mjs', () => {
  for (const file of [CREDITS, ENROLL]) {
    assert.doesNotMatch(
      read(file),
      /(?:import|from)\s*['"][^'"]*http-json\.mjs['"]/,
      `${file} 属 ADR-003 类二，不得 import http-json.mjs，避免 sendJson 抹掉 content-length 与写失败保护`,
    );
  }
});
