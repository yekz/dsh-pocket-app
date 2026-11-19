import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
// 注释里会解释"为什么不再写这句话"，比对时先把注释剥掉，只看真正会渲染/执行的部分。
const withoutComments = (src) => src.replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*\/\/.*$/gm, '');

test('骨架屏不写状态文案，只画画灰条', () => {
  // 「正在打开会话…」是最容易变成假进度的一句话：卡住时它看起来像在等一个永远不来的响应。
  // 灰条只表示"还在准备"，不承诺具体动作。
  const chat = withoutComments(read('app/index.html')).slice(
    withoutComments(read('app/index.html')).indexOf('<section id="chat"'),
  );
  assert.doesNotMatch(chat.slice(0, 900), /正在打开会话/, '聊天骨架不再写这句话');
  assert.match(chat.slice(0, 900), /chat-skeleton-line/, '灰条要留着，否则 await import 期间是白屏');
});

test('中继盖层不写状态文案，只留一个能点的出口', () => {
  const proxy = withoutComments(read('lib/proxy.mjs'));
  assert.doesNotMatch(proxy, /textContent\s*=\s*'正在打开会话/, '盖层不再写这句话');
  assert.match(proxy, /hint\.textContent='点一下跳过'/, '要留一条能点走的提示，否则慢机器上没人知道能跳过');
});

test('已经没人用的骨架文案样式要删掉', () => {
  const css = read('app/src/style.css');
  assert.doesNotMatch(css, /\.chat-skeleton-hint/, '样式跟着文案一起删，别留死规则');
  assert.match(css, /\.chat-skeleton-line/, '灰条的样式仍需要');
});
