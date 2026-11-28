// P2-10 跨语言契约：lib/proxy.mjs 与 LineRelay.kt（安卓中继）都引用契约生成物。
// 退役的本机反代不再参与字节转发；cookie 名与 Host/token 安全规则仍须两端一致。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TOKEN_COOKIE } from '../../lib/generated/contracts.mjs';

const read210 = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const JS = read210('lib/proxy.mjs');
const KT = read210('app/src-tauri/android/native/LineRelay.kt');
const GEN = read210('app/src-tauri/android/native/GeneratedContracts.kt');
const cookieOf210 = (src, re) => re.exec(src)?.[1];

test('两端登录 cookie 名同源：proxy 与 Kotlin 都引用契约生成物', () => {
  assert.match(
    JS,
    /import\s*\{[^}]*\bTOKEN_COOKIE\b[^}]*\}\s*from\s*['"]\.\/generated\/contracts\.mjs['"]/,
    'proxy 必须从 ./generated/contracts.mjs import TOKEN_COOKIE',
  );
  assert.doesNotMatch(JS, /const\s+TOKEN_COOKIE\s*=\s*['"][^'"]+['"]/, 'proxy 不得再写死 cookie 名字面量');

  const kt = cookieOf210(GEN, /const val TOKEN_COOKIE: String = "([^"]+)"/);
  assert.ok(kt, 'Kotlin 生成物必须定义 cookie 名常量');
  assert.equal(kt, TOKEN_COOKIE, 'Kotlin 生成值必须等于契约生成值');
  assert.match(KT, /GeneratedContracts\.TOKEN_COOKIE/, 'LineRelay 必须引用生成常量，不再手抄');
});

test('Host 一律改写成上游自己的名字（中转安全审计 F1：绝不透传客户端 Host）', () => {
  assert.match(JS, /function loopbackAuthority\(headers, upstream\)/, '插件必须有统一的 Host 改写函数');
  assert.match(JS, /out\.host = authority/, '插件必须覆盖 Host 为上游 host:port');
  assert.match(KT, /sb\.append\("Host: "\)\.append\(t\.hostHeader\)/, '安卓中继必须覆盖 Host 为 t.hostHeader');
});

test('token 只在没有 cookie 凭据时注入请求行（防止 302 打转）', () => {
  assert.match(
    JS,
    /upstreamPathWithLaunchToken\(cleanPath, req\.method, req\.headers\.cookie, launchTok\)/,
    '插件必须按当前 cookie 判断是否需要补 token',
  );
  assert.match(JS, /const didInjectToken = upstreamPath !== cleanPath/, '插件必须记录本轮是否补过 token');
  assert.match(KT, /hasCookie = !force && cookie\.contains\("\$TOKEN_COOKIE="\)/, '安卓中继无 cookie 才补 token');
});

test('合法差异被钉住：插件统一小写头名，Kotlin 保留升级连接、剥离 proxy-connection', () => {
  assert.match(JS, /out\[lk\] = v/, '插件统一小写头名，避免大小写键并存产生重复头');
  assert.match(KT, /"proxy-connection" -> \{\}/, '安卓中继必须剥掉 proxy-connection');
  assert.match(KT, /line\.contains\("upgrade", ignoreCase = true\)/, '安卓中继必须原样保留 Upgrade 头');
});
