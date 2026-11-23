// 结构守卫：积分端点常量与 Node 侧取数的四处接线不能被合并静默拆掉。
// 与 artifacts-wiring.test.js / live-wiring.test.js 同款：端点跨
// credits/proxy/service/index 四处，缺一处就表现为「右栏积分永远 unavailable」，
// 而单测各自都绿——所以钉住源码。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('端点常量只在 lib/credits.mjs 定义一次（SSOT）', () => {
  const credits = read('lib/credits.mjs');
  assert.match(credits, /export const CREDITS_PATH = '\/__dsh-pocket\/credits'/);
  const literal = "'/__dsh-pocket/credits'";
  assert.equal(credits.split(literal).length - 1, 1, `${literal} 在 credits.mjs 里必须只定义一次`);

  // 四处接线文件不许各自硬编码路径，必须从 credits.mjs 引用。
  for (const file of ['lib/proxy.mjs', 'lib/service.mjs', 'lib/index.js']) {
    const text = read(file);
    assert.equal(text.includes(literal), false, `${file} 不许硬编码积分端点路径（SSOT）`);
  }
});

test('proxy 从 credits.mjs import 常量，并在统一 authCheck 之后本地短路', () => {
  const proxy = read('lib/proxy.mjs');
  assert.match(proxy, /import \{[^}]*CREDITS_PATH[^}]*\} from '\.\/credits\.mjs'/, 'proxy 必须 import CREDITS_PATH');
  assert.match(proxy, /credits = null/, 'proxy 必须接收 credits 选项');
  assert.match(proxy, /credits\.handleRequest\(req, res\)/, 'proxy 必须把请求交给积分中枢');
  assert.match(proxy, /if \(credits\) \{/, 'proxy 必须有积分端点本地短路分支');

  const authAt = proxy.indexOf('const authResult = earlyAuth');
  const creditsAt = proxy.indexOf('credits.handleRequest(req, res)');
  assert.ok(authAt > 0 && creditsAt > authAt, '积分短路必须在统一 authCheck 之后，不许新增免认证入口');
});

test('index 建积分中枢并接进 service，service 再透传给 proxy', () => {
  const index = read('lib/index.js');
  assert.match(index, /import \{[^}]*createCreditsHub[^}]*\} from '\.\/credits\.mjs'/, 'index 必须 import 中枢工厂');
  assert.match(index, /createCreditsHub\(\{/, 'index 必须真的创建积分中枢');
  assert.match(index, /credits: creditsHub/, '中枢必须传给 createPocketService');

  const service = read('lib/service.mjs');
  assert.match(service, /credits = null/, 'service 必须接收 credits 选项');
  assert.match(service, /\.\.\.\(credits \? \{ credits \} : \{\}\)/, 'service 必须把中枢透传给代理');
});

test('取数链只走 Node 侧：dshLaunchTokenOf + dsh-auth cookie + channel-pack', () => {
  const credits = read('lib/credits.mjs');
  assert.match(credits, /import \{ dshLaunchTokenOf \} from '\.\/dsh-launch-token\.mjs'/, '必须复用启动 token SSOT');
  assert.match(credits, /createSharedFetchHandler\('\/api'\)/, 'OFM 必须走进程内 channel-pack');
  assert.match(credits, /dsh-auth-/, '必须只挑 dsh-auth-* cookie');
  assert.match(credits, /getSetCookie/, '必须处理多值 Set-Cookie');

  // 凭据不得进日志：日志调用里不许出现 token 变量或 cookie 变量。
  for (const line of credits.split('\n')) {
    if (!/log\?\./.test(line) && !/logger\./.test(line)) continue;
    assert.ok(!/token|cookie/i.test(line), `日志行不许含凭据字段：${line.trim()}`);
  }
});
