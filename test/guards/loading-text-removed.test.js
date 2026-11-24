import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
// 注释里会解释"为什么不再写这句话"，比对时先把注释剥掉，只看真正会渲染/执行的部分。
const withoutComments = (src) => src.replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*\/\/.*$/gm, '');

test('聊天骨架整块删除，不再写假进度文案', () => {
  // 「正在打开会话…」是最容易变成假进度的一句话：卡住时它看起来像在等一个永远不来的响应。
  // React 聊天页退役后，骨架与挂载容器一起删除，不再需要 await import 的占位。
  const chat = withoutComments(read('app/index.html')).slice(
    withoutComments(read('app/index.html')).indexOf('<section id="chat"'),
  );
  assert.doesNotMatch(chat.slice(0, 900), /正在打开会话/, '聊天骨架不再写这句话');
  assert.doesNotMatch(chat.slice(0, 900), /chatRoot|chat-skeleton/, '骨架与挂载容器应整块删除');
});

test('代理注入脚本不写点一下跳过这类假进度文案', () => {
  const proxy = withoutComments(read('lib/proxy.mjs'));
  assert.doesNotMatch(proxy, /textContent\s*=\s*'正在打开会话/, '盖层不再写这句话');
  assert.doesNotMatch(proxy, /点一下跳过/, '盖层提示文案已随盖层整体删除');
});

test('骨架样式全部删除，不留死规则', () => {
  const css = read('app/src/style.css');
  assert.doesNotMatch(css, /chat-skeleton/, '骨架样式跟着页面一起删，别留死规则');
});
