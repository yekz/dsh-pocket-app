// lib.rs 的注释说 x-dsh-pocket-app 能豁免 ?token= 限速，lib/proxy.mjs 不是这样做的。
//
// 代理的限速只看「有没有带 ?token=」和「有没有有效的 dsh_pocket_token cookie」：
// x-dsh-pocket-app 从头到尾没有被读过。它由客户端随手就能伪造，拿它豁免等于
// 给穷举开旁路（行为由 test/proxy.test.js 1b / 1c 钉住）。注释写成「带上就不算
// 猜密码」，下一个人就会以为存在一条免认证旁路，甚至据此删掉真正的冷却逻辑。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const rust = read('app/src-tauri/src/lib.rs');
const proxy = read('lib/proxy.mjs');

test('代理不读 App 头做限速豁免，?token= 一律算一次密码尝试', () => {
  assert.doesNotMatch(
    proxy,
    /headers\[\s*['"]x-dsh-pocket-app['"]\s*\]/i,
    'lib/proxy.mjs 不许读这个头放行：该头可伪造',
  );
  assert.match(proxy, /const isGuess = hasQueryToken\(req\)/, '算不算尝试只看有没有带 token');
  assert.match(proxy, /const cookieLoggedIn = /, '唯一的豁免是有效的 token cookie');
});

test('lib.rs 每处 App 头注释都写清它不豁免鉴权', () => {
  const mentions = [...rust.matchAll(/x-dsh-pocket-app/g)].map((m) => m.index);
  assert.ok(mentions.length >= 5, `App 头提及处应有 5 处以上，实际 ${mentions.length}`);
  for (const at of mentions) {
    const around = rust.slice(Math.max(0, at - 500), at + 500);
    const where = around.split('\n').find((line) => line.includes('x-dsh-pocket-app')) ?? '';
    assert.match(
      around,
      /可伪造|不参与限速|不改变鉴权结论/,
      `这处注释仍在暗示 App 头能豁免限速：${where.trim()}`,
    );
  }
});
