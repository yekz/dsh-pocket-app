import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findScrollEl,
  isNearBottom,
  isAtTop,
  scrollToBottom,
  mergeOlderMessages,
  attachScroll,
} from '../app/src/chat-scroll.js';

// 聊天消息流的滚动控制：CopilotKit 自带 pin-to-bottom 管新消息，
// 这里补它没做的两件事——首次注入历史后强制贴底、上滚到顶触发加载更早。
// 纯 DOM 逻辑抽成函数，node:test 用假元素直接测，浏览器侧只做注入。

function fakeEl({ scrollHeight = 0, clientHeight = 0, scrollTop = 0 } = {}) {
  const el = { scrollHeight, clientHeight, scrollTop, parentElement: null, scrollToCalls: [] };
  el.scrollTo = (opts) => {
    el.scrollToCalls.push(opts);
    if (typeof opts?.top === 'number') el.scrollTop = opts.top;
  };
  return el;
}

test('findScrollEl 从 copilot-scroll-content 往上找第一个可滚动祖先', () => {
  const root = fakeEl();
  const scroll = fakeEl({ scrollHeight: 900, clientHeight: 300 });
  const content = fakeEl({ scrollHeight: 900, clientHeight: 900 });
  content.parentElement = scroll;
  scroll.parentElement = root;
  root.querySelector = (sel) => (sel.includes('copilot-scroll-content') ? content : null);
  assert.equal(findScrollEl(root), scroll, '要返回真正滚动的祖先，不是内容 div');
});

test('findScrollEl 没有 copilot-scroll-content 时返回 null', () => {
  const root = fakeEl();
  root.querySelector = () => null;
  assert.equal(findScrollEl(root), null, '找不到内容节点就 null，调用方据此跳过');
});

test('findScrollEl 没有可滚动祖先时返回 null', () => {
  const root = fakeEl();
  const content = fakeEl({ scrollHeight: 200, clientHeight: 200 });
  content.parentElement = root;
  root.querySelector = () => content;
  assert.equal(findScrollEl(root), null, '内容没溢出就没有滚动容器');
});

test('isNearBottom 判定贴底：底部距离在阈值内算 true', () => {
  const el = fakeEl({ scrollHeight: 1000, clientHeight: 300, scrollTop: 690 });
  assert.equal(isNearBottom(el, 20), true, '底部差 10px 算贴底');
  el.scrollTop = 400;
  assert.equal(isNearBottom(el, 20), false, '差 300px 不算贴底');
});

test('isAtTop 判定到顶：scrollTop 在阈值内算 true', () => {
  const el = fakeEl({ scrollTop: 10 });
  assert.equal(isAtTop(el, 48), true, '顶部 10px 算到顶');
  el.scrollTop = 120;
  assert.equal(isAtTop(el, 48), false, '滚下去了不算到顶');
});

test('scrollToBottom 把容器滚到 scrollHeight', () => {
  const el = fakeEl({ scrollHeight: 1000, clientHeight: 300 });
  scrollToBottom(el, 'instant');
  assert.equal(el.scrollToCalls.length, 1, '要调一次 scrollTo');
  assert.equal(el.scrollToCalls[0].top, 1000, '滚到底部');
  assert.equal(el.scrollToCalls[0].behavior, 'instant', '首次贴底用 instant 不要动画');
});

test('mergeOlderMessages 按 id 去重且更早的排在前面', () => {
  const older = [
    { id: '1', role: 'user', content: '旧1' },
    { id: '2', role: 'assistant', content: '旧2' },
  ];
  const current = [
    { id: '2', role: 'assistant', content: '新2' },
    { id: '3', role: 'user', content: '新3' },
  ];
  const merged = mergeOlderMessages(older, current);
  assert.deepEqual(merged.map((m) => m.id), ['1', '2', '3'], '并集按旧→新顺序，重复 id 只留一个');
  assert.equal(merged[1].content, '新2', '重叠消息保留当前版本（较新）');
});

test('mergeOlderMessages 容忍空输入', () => {
  assert.deepEqual(mergeOlderMessages([], [{ id: 'a' }]).map((m) => m.id), ['a']);
  assert.deepEqual(mergeOlderMessages([{ id: 'a' }], []).map((m) => m.id), ['a']);
  assert.deepEqual(mergeOlderMessages(null, undefined), []);
});

// 假 root + 可注入 scheduler：真机 WebView 的 scroll 事件完全不触发，
// attachScroll 改成轮询 scrollTop。测试直接拿 tick 回调手动驱动。
function fakeRootWithScroll(el) {
  const root = fakeEl();
  const content = fakeEl({ scrollHeight: 900, clientHeight: 900 });
  content.parentElement = el;
  el.parentElement = root;
  root.querySelector = (sel) => (sel.includes('copilot-scroll-content') ? content : null);
  return root;
}

function fakeScheduler() {
  let tick = null;
  let cleared = false;
  return {
    setInterval(fn) { tick = fn; return 1; },
    clearInterval() { cleared = true; },
    fire() { tick?.(); },
    get cleared() { return cleared; },
  };
}

test('attachScroll 轮询 scrollTop，上滚到顶触发 onLoadOlder 且只在边沿触发一次', () => {
  const el = fakeEl({ scrollHeight: 900, clientHeight: 300, scrollTop: 200 });
  const root = fakeRootWithScroll(el);
  const sched = fakeScheduler();
  let loads = 0;
  const detach = attachScroll(root, {
    onLoadOlder: () => { loads += 1; },
    log: () => {},
    scheduler: sched,
  });

  el.scrollTop = 10;
  sched.fire();
  assert.equal(loads, 1, '到顶触发一次加载更早');
  sched.fire();
  assert.equal(loads, 1, '还在顶部时不重复触发');

  el.scrollTop = 200;
  sched.fire();
  el.scrollTop = 5;
  sched.fire();
  assert.equal(loads, 2, '离开顶部再回来，允许再次触发');

  detach();
  assert.equal(sched.cleared, true, 'detach 要清掉定时器');
});

test('attachScroll 忽略不可滚动容器（range<50）', () => {
  const flat = fakeEl({ scrollHeight: 300, clientHeight: 300, scrollTop: 0 });
  const root = fakeRootWithScroll(flat);
  const sched = fakeScheduler();
  let loads = 0;
  attachScroll(root, { onLoadOlder: () => { loads += 1; }, log: () => {}, scheduler: sched });
  sched.fire();
  assert.equal(loads, 0, '没有可滚动范围的容器不触发');
});

test('attachScroll 正在加载时不重复触发', () => {
  const el = fakeEl({ scrollHeight: 900, clientHeight: 300, scrollTop: 200 });
  const root = fakeRootWithScroll(el);
  const sched = fakeScheduler();
  let loads = 0;
  let inFlight = false;
  attachScroll(root, {
    onLoadOlder: () => { loads += 1; },
    isLoading: () => inFlight,
    log: () => {},
    scheduler: sched,
  });
  el.scrollTop = 0;
  sched.fire();
  assert.equal(loads, 1);
  inFlight = true;
  el.scrollTop = 100;
  sched.fire();
  el.scrollTop = 0;
  sched.fire();
  assert.equal(loads, 1, '加载中不重复请求');
});
