// HTTP JSON 响应助手单源守卫（ADR-003）：八个本地端点共用 lib/http-json.mjs 的 sendJson。
// 边界外：notify.mjs 的 sendJson(code, obj) 写 SSE 通知，relay-client.mjs 的
// sendJson(type, id, obj) 写隧道帧，两者签名不同，不纳入本守卫的消费方名单。
// 类二边界外：credits-routes.mjs 与 tailcat-enroll-endpoint.mjs 带 content-length
// 或写失败保护，语义不同，ADR-003 明确排除。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (p) => readFileSync(`${root}/${p}`, 'utf8');

// ADR-003 的迁移名单恰好八方，新增无 content-length 的本地 JSON 端点必须复用同一助手。
const CONSUMERS = [
  'lib/archive.mjs',
  'lib/native-new-session.mjs',
  'lib/native/attachment.mjs',
  'lib/native/cancel.mjs',
  'lib/native/queue.mjs',
  'lib/native/send.mjs',
  'lib/artifacts-diff.mjs',
  'lib/git-diff.mjs',
];
// 类二两文件带 content-length / 写失败保护，语义不同，ADR-003 排除在单源名单之外。
const EXCLUDED_CLASS_TWO = [
  'lib/credits-routes.mjs',
  'lib/tailcat-enroll-endpoint.mjs',
];
const SHARED = 'lib/http-json.mjs';

/** 取共享模块里 sendJson 的函数体；取不到就返回空串，让断言给出中文失败信息。 */
function sendJsonBody() {
  if (!existsSync(`${root}/${SHARED}`)) return '';
  const src = read(SHARED);
  const def = /(?:function\s+sendJson\s*\([^)]*\)|const\s+sendJson\s*=\s*(?:\([^)]*\)|[\w$]+)\s*=>)\s*\{/.exec(src);
  if (!def) return '';
  const start = src.indexOf('{', def.index + def[0].length - 1);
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

test('ADR-003 八方消费方都不再定义本地 sendJson', () => {
  for (const p of CONSUMERS) {
    assert.doesNotMatch(
      read(p),
      /(?:function\s+sendJson\s*\(|(?:const|let|var)\s+sendJson\s*=)/,
      `${p} 不得保留本地 sendJson 定义（含 function 声明、箭头与函数表达式）`,
    );
  }
});

test('ADR-003 八方消费方都从 http-json.mjs 导入 sendJson', () => {
  for (const p of CONSUMERS) {
    assert.match(
      read(p),
      /^import\s*\{[^}]*\bsendJson\b[^}]*\}\s*from\s*['"][^'"]*http-json\.mjs['"]/m,
      `${p} 必须 import { sendJson } from '.../http-json.mjs'`,
    );
  }
});

test('ADR-003 八方消费方实际调用导入的 sendJson', () => {
  for (const p of CONSUMERS) {
    const src = read(p);
    const calls = [...src.matchAll(/\bsendJson\s*\(/g)];
    assert.ok(calls.length >= 1, `${p} 必须实际调用 sendJson，不能只 import 不用`);
  }
});

test('ADR-003 两个新增消费方不再定义本地 send JSON 响应助手', () => {
  const anyLocalHelper = /(?:(?:const|let|var)\s+send\s*=\s*(?:\(|function\b|async\b)|function\s+send\s*\()/;
  for (const p of ['lib/artifacts-diff.mjs', 'lib/git-diff.mjs']) {
    assert.doesNotMatch(
      read(p),
      anyLocalHelper,
      `${p} 已迁移到 sendJson，不得保留 send 的本地定义（箭头/函数表达式/async 变体）`,
    );
  }
});

test('共享模块存在并具名导出 sendJson', () => {
  assert.ok(existsSync(`${root}/${SHARED}`), `${SHARED} 必须存在`);
  assert.match(
    read(SHARED),
    /export\s+(?:async\s+)?function\s+sendJson\b|export\s+(?:const|let|var)\s+sendJson\b|export\s*\{[^}]*\bsendJson\b[^}]*\}/,
    `${SHARED} 必须具名导出 sendJson`,
  );
});

test('sendJson 函数体写入 JSON content-type 响应头', () => {
  const body = sendJsonBody();
  assert.ok(body, `${SHARED} 的 sendJson 必须有可检查的函数体`);
  assert.ok(body.includes("'content-type'"), "函数体必须包含 'content-type' 头名");
  assert.ok(body.includes("'application/json; charset=utf-8'"), "函数体必须写 'application/json; charset=utf-8'");
});

test('sendJson 函数体写入 no-store 缓存头', () => {
  const body = sendJsonBody();
  assert.ok(body, `${SHARED} 的 sendJson 必须有可检查的函数体`);
  assert.ok(body.includes("'cache-control'"), "函数体必须包含 'cache-control' 头名");
  assert.ok(body.includes("'no-store'"), "函数体必须写 'no-store'");
});

test('sendJson 函数体用 JSON.stringify 序列化 body', () => {
  const body = sendJsonBody();
  assert.ok(body, `${SHARED} 的 sendJson 必须有可检查的函数体`);
  assert.match(body, /\.end\s*\(\s*JSON\.stringify\s*\(/, '函数体必须用 res.end(JSON.stringify(...)) 序列化，不能退化成 String(body)');
});

test('ADR-002 名单排除 notify.mjs 的 SSE sendJson', () => {
  assert.equal(
    CONSUMERS.includes('lib/notify.mjs'),
    false,
    'notify.mjs 的 sendJson(code, obj) 写 SSE 通知，边界外，不得纳入单源名单',
  );
});

test('ADR-002 名单排除 relay-client.mjs 的隧道帧 sendJson', () => {
  assert.equal(
    CONSUMERS.includes('lib/relay-client.mjs'),
    false,
    'relay-client.mjs 的 sendJson(type, id, obj) 写隧道帧，边界外，不得纳入单源名单',
  );
});

test('ADR-003 名单排除带 content-length / 写失败保护的类二端点', () => {
  for (const p of EXCLUDED_CLASS_TWO) {
    assert.equal(
      CONSUMERS.includes(p),
      false,
      `${p} 带 content-length / 写失败保护，语义不同，ADR-003 边界外，不得纳入单源名单`,
    );
  }
});
