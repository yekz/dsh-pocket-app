import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

// 模式切换的两处回归守卫（源码文本契约，跨 JS/Kotlin 不好做单元级复现）。
// BUG A：切模式落地分支 showBootCover 后，成功路径没 hideBootCover，只能等
//        全局 8s 兜底定时器揭盖 —— 表现为「第二次切原生卡在正在切换」。
// BUG B：openChatView 不 noteViewed，lastViewed 停留在过期会话 —— 表现为
//        「切模式后当前会话不加载，切别条会话才显示」。

test('bootServer 落地成功后立刻揭掉「正在切换」遮罩，不等 8s 兜底定时器', () => {
  const main = read('app/src/main.js');
  const start = main.indexOf("showBootCover('正在切换…')");
  assert.ok(start >= 0, '要能找到 bootServer 分支的遮罩调用');
  const block = main.slice(start, start + 2000);
  assert.match(block, /await\s+connect\(target\)/, '成功路径要 connect 目标机器');
  assert.match(
    block,
    /await\s+connect\(target\);[\s\S]{0,80}?hideBootCover\(\)/,
    'connect 成功后必须立刻 hideBootCover，否则遮罩只能等全局 8s 定时器才揭掉',
  );
});

test('openChatView 把打开的会话记入最近看过，避免模式切换落到过期会话', () => {
  const main = read('app/src/main.js');
  const sig = main.indexOf('async function openChatView(serverId, sessionId)');
  assert.ok(sig >= 0, '要能定位 openChatView');
  const end = main.indexOf('/** 顶栏', sig);
  const body = main.slice(sig, end > sig ? end : sig + 1600);
  assert.match(
    body,
    /noteViewed\(serverId,\s*sessionId\)/,
    'openChatView 必须 noteViewed，否则 lastViewed 不更新，切模式会打开旧会话',
  );
});
