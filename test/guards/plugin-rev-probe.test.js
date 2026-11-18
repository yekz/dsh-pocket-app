// 插件包哈希只在「带对的访问密码」的 ?pocket-check=1 上带回来。
//
// 代理把 `x-dsh-pocket-plugin-rev` 挂在预检响应上，而预检在密码门之后：
// 不带 token 的请求落到登录页（200 HTML），既拿不到头也不会被算成 204。
// 所以探测必须把这条线的密码带上，否则诊断面板永远显示「未上报」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const lib = readFileSync(new URL('../../app/src-tauri/src/lib.rs', import.meta.url), 'utf8');
const line = readFileSync(new URL('../../app/src-tauri/src/line.rs', import.meta.url), 'utf8');

test('探测请求带上这条线的访问密码，否则拿不到插件包哈希', () => {
  assert.match(
    lib,
    /pub fn probe_detail_with\(base: &str, pin: &str, timeout_ms: u64\)/,
    'probe_detail_with 要能收到密码',
  );
  assert.match(
    lib,
    /if !pin\.is_empty\(\) \{[\s\S]{0,200}token=/,
    '有密码时探测 URL 必须拼上 token=',
  );
});

test('三条线路各自把密码传给探测', () => {
  assert.match(line, /fn http_probe\(entry: &str, pin: &str\)/, 'http_probe 要收密码');
  assert.match(
    line,
    /fn http_probe_with\(entry: &str, pin: &str, timeout_ms: Option<u64>\)/,
    'http_probe_with 要收密码',
  );
  assert.match(
    line,
    /Some\(url\) => http_probe\(&url, &self\.pin\(ctx\)\)/,
    '内网与中转线路的探测要带上自己的密码',
  );
  assert.match(
    line,
    /http_probe_with\(&url, &self\.pin\(ctx\), Some\(PROBE_TIMEOUT_WAN_MS\)\)/,
    'Tailcat 线路的探测也要带上密码',
  );
});

test('预检响应上的哈希头仍然在密码门之后（不放宽成免认证入口）', () => {
  const proxy = readFileSync(new URL('../../lib/proxy.mjs', import.meta.url), 'utf8');
  const gate = proxy.indexOf('const earlyAuth = authCheck(');
  const check = proxy.indexOf('[?&]pocket-check=1');
  assert.ok(gate > 0, '代理里要有密码门');
  assert.ok(check > gate, '预检必须排在密码门之后，不能变成免认证入口');
});
