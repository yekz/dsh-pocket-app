// 设备日志里不许出现访问 PIN。
//
// LineRelay 的 [nav] 日志打的是 req.path，而 req.path 是原始 request-target：
// 没有凭据 cookie 时 withToken 会把 `?token=<PIN>` 拼进 query。整条落到
// pocket-log.txt，就是把设备访问密码明文写进应用私有目录（adb / 备份都能读）。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const relay = read('app/src-tauri/android/native/LineRelay.kt');

/** 取一个函数块（从签名到两空格缩进的右花括号）。 */
function block(signature, from = relay) {
  const start = from.indexOf(signature);
  assert.notEqual(start, -1, `找不到 ${signature}`);
  const brace = from.indexOf('{', start);
  return from.slice(start, from.indexOf('\n  }', brace));
}

test('日志不打原始 request-target（query 里可能有 token=<PIN>）', () => {
  const offenders = relay
    .split('\n')
    .filter((line) => /\bnote(?:Warn)?\("/.test(line) && line.includes('${req.path}'));
  assert.equal(
    offenders.length,
    0,
    `这些日志行直接写 req.path，会把整条 query 落到 pocket-log.txt：\n${offenders.join('\n')}`,
  );
});

test('日志地址先剥 query，只留 pathname', () => {
  const body = block('fun logPath(');
  assert.match(body, /substringBefore\('\?'\)/, 'logPath 必须先剥掉 query 再记');
});

test('四条 [nav] 记录都走 logPath', () => {
  const navWithPath = relay
    .split('\n')
    .filter((line) => line.includes('[nav]') && /\bnote\("/.test(line) && line.includes('req.path'));
  assert.equal(navWithPath.length, 4, '未就绪 / 请求地址 / 连不上 / 响应 四条都要带页面路径');
  for (const line of navWithPath) {
    assert.ok(line.includes('logPath(req.path)'), `导航日志必须只记 pathname：${line.trim()}`);
  }
});

test('写盘前兜底遮掉 token= 原文', () => {
  const literal = /TOKEN_IN_LOG = Regex\("""([\s\S]*?)"""\)/.exec(relay);
  assert.ok(literal, '缺 TOKEN_IN_LOG 遮罩正则：任何日志都不许出现 token= 原文');
  const masked = 'GET /?token=424242 HTTP/1.1'.replace(new RegExp(literal[1]), 'token=***');
  assert.ok(!masked.includes('424242'), `遮罩漏掉了 PIN：${masked}`);
  const objectBody = relay.slice(relay.indexOf('object LineRelay'));
  for (const signature of ['fun note(message: String)', 'fun noteWarn(message: String)']) {
    assert.match(block(signature, objectBody), /redactForLog\(/, `${signature} 写盘前必须过 redactForLog`);
  }
});
