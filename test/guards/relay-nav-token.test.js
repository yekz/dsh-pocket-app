import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('换电脑时的导航要扔掉上一台的登录 cookie，强制带当前这台的 pin', () => {
  // 现象（模拟器实测）：抽屉里点另一台电脑的会话，页面停在「请输入访问密码」。
  // 原因：cookie 按域名存、不按端口存，两台电脑共用 http://127.0.0.1:<端口>；
  // 上一台留下的 dsh_pocket_token 让这台代理不认，而 withToken 看到 cookie
  // 就把 ?token= 摘掉了。导航这一拍必须换凭据。
  const relay = read('app/src-tauri/android/native/LineRelay.kt');
  assert.match(relay, /hasCookie = !force && cookie\.contains/, '换机器那一次不认旧 cookie，pin 要带上');
  assert.match(relay, /val force = nav && tokenForced/, '只在换机器后的第一次导航强制');
  assert.match(relay, /if \(force\) tokenForced = false/, '强制一次就清掉，否则上游 302 永远收敛不了');
  assert.match(relay, /private fun dropPocketCookie\(/, '要把 pocket 自己的登录 cookie 摘掉');
  const fn = relay.slice(relay.indexOf('private fun rewriteRequest('));
  assert.match(fn.slice(0, 1600), /if \(force\) \{[\s\S]{0,200}dropPocketCookie/, '强制那一次把 cookie 头过一遍 dropPocketCookie');
});

test('导航标记要传进 rewriteRequest', () => {
  const relay = read('app/src-tauri/android/native/LineRelay.kt');
  assert.match(relay, /rewriteRequest\(req, t, nav\)/, '调用处要把 nav 传下去');
});
