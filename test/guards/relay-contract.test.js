// P2-10 跨语言契约：lib/proxy.mjs（权威）、embed_proxy.rs（桌面反代）、LineRelay.kt（安卓中继）
// 三方在 cookie 名与 Host/token 安全规则上必须一致；各自的合法差异也被钉住，禁止被误合并。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read210 = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const JS = read210('lib/proxy.mjs');
const RS = read210('app/src-tauri/src/embed_proxy.rs');
const KT = read210('app/src-tauri/android/native/LineRelay.kt');
const cookieOf210 = (src, re) => re.exec(src)?.[1];

test('三端登录 cookie 名同源：以 lib/proxy.mjs 为唯一权威', () => {
  const js = cookieOf210(JS, /const TOKEN_COOKIE\s*=\s*'([^']+)'/);
  const rs = cookieOf210(RS, /pub const TOKEN_COOKIE:\s*&str\s*=\s*"([^"]+)"/);
  const kt = cookieOf210(KT, /TOKEN_COOKIE = "([^"]+)"/);
  assert.ok(js && rs && kt, '三端都要定义 cookie 名常量');
  assert.equal(rs, js, 'embed_proxy.rs 的 cookie 名必须等于 lib/proxy.mjs');
  assert.equal(kt, js, 'LineRelay.kt 的 cookie 名必须等于 lib/proxy.mjs');
});

test('Host 一律改写成上游自己的名字（中转安全审计 F1：绝不透传客户端 Host）', () => {
  assert.match(RS, /Host: \{\}:\{\}/, 'Rust 反代必须覆盖 Host 为 upstream.host:port');
  assert.match(KT, /sb\.append\("Host: "\)\.append\(t\.hostHeader\)/, '安卓中继必须覆盖 Host 为 t.hostHeader');
});

test('token 只在没有 cookie 凭据时注入请求行（防止 302 打转）', () => {
  assert.match(RS, /inject = !has_cookie_token && !target_has_token\(target\)/, 'Rust 无 cookie 才补 token');
  assert.match(KT, /hasCookie = !force && cookie\.contains\("\$TOKEN_COOKIE="\)/, 'Kotlin 无 cookie 才补 token');
});

test('合法差异被显式钉住：Rust 保留 Origin/Referer，Kotlin 保留升级连接、剥离 proxy-connection', () => {
  assert.match(RS, /Origin \/ Referer 一律原样转发/, 'Rust 不改 Origin/Referer 的理由必须留在代码里');
  assert.match(KT, /"proxy-connection" -> \{\}/, '安卓中继必须剥掉 proxy-connection');
  assert.match(KT, /line\.contains\("upgrade", ignoreCase = true\)/, '安卓中继必须原样保留 Upgrade 头');
});