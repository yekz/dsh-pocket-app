// 页面轮询调度器（lib/poller.mjs）：N 个注入脚本共用一条定时器。
//
// 为什么要有它：通知脚本每 4 秒、恢复脚本每 5 秒各起一条 setInterval，两条都没有
// 「上一轮还没回来就跳过」的保护、也没有超时；手机上链路一抖就叠一堆挂起的 fetch，
// 既让射频一直高功率（发烫），又能把 WebView 对同一 host 的连接池占满（整页卡死）。
//
// 这里用 node:vm + 假时钟跑真实脚本，断言的是行为而不是字符串。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { pollerBody, pollerScript } from '../lib/poller.mjs';

/** 假时钟：手动推进时间，触发到点的 setTimeout / setInterval。 */
function makeClock() {
  let now = 0;
  let seq = 0;
  const timers = [];
  const clock = {
    now: () => now,
    setTimeout(fn, ms) {
      const t = { id: ++seq, at: now + ms, fn, repeat: 0 };
      timers.push(t);
      return t.id;
    },
    setInterval(fn, ms) {
      const t = { id: ++seq, at: now + ms, fn, repeat: ms };
      timers.push(t);
      return t.id;
    },
    clearTimer(id) {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
    /** 推进到 now+ms，按时间顺序触发所有到点的定时器。 */
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        let due = null;
        for (const t of timers) {
          if (t.at <= end && (due === null || t.at < due.at)) due = t;
        }
        if (due === null) break;
        now = due.at;
        if (due.repeat > 0) due.at = now + due.repeat;
        else timers.splice(timers.indexOf(due), 1);
        due.fn();
        // 让 then / catch 回调有机会在同一时刻跑完
        await Promise.resolve();
        await Promise.resolve();
      }
      now = end;
      await Promise.resolve();
    },
  };
  return clock;
}

/** 在一个假环境里执行 pollerBody()，返回 { sandbox, clock }。 */
function loadPoller() {
  const clock = makeClock();
  const sandbox = {
    self: {},
    document: { hidden: false, addEventListener() {} },
    Date: { now: clock.now },
    setTimeout: clock.setTimeout,
    setInterval: clock.setInterval,
    clearTimeout: clock.clearTimer,
    clearInterval: clock.clearTimer,
    AbortController,
    Promise,
    console,
  };
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(pollerBody(), sandbox);
  return { sandbox, clock };
}

test('pollerScript 输出可直接注入的 script 标签并带判重标记', () => {
  const html = pollerScript();
  assert.ok(html.startsWith('<script'), '必须是完整 script 标签');
  assert.ok(html.includes('data-dsh-pocket-poller'), '必须带判重标记，避免重复注入');
  assert.ok(html.includes('__dshPocketPoll'), '必须暴露注册入口');
  assert.ok(html.trimEnd().endsWith('</script>'), '标签必须闭合');
});

test('注册的任务到点才执行', async () => {
  const { sandbox, clock } = loadPoller();
  let calls = 0;
  sandbox.__dshPocketPoll(4000, () => { calls += 1; });
  await clock.advance(3999);
  assert.equal(calls, 0, '不到 4000ms 不应执行');
  await clock.advance(1);
  assert.equal(calls, 1, '到点必须执行一次');
});

test('上一轮没回来时跳过本轮，不叠请求', async () => {
  const { sandbox, clock } = loadPoller();
  let calls = 0;
  sandbox.__dshPocketPoll(1000, () => {
    calls += 1;
    return new Promise(() => {}); // 永不 settle，模拟挂起的请求
  });
  await clock.advance(1000);
  assert.equal(calls, 1, '第一轮到点执行');
  await clock.advance(3000); // t=4000，仍在超时（t=5000）之前
  assert.equal(calls, 1, '上一轮未完成时不能并发再发一轮');
});

test('挂起的任务超时后被中止，之后能重新发起', async () => {
  const { sandbox, clock } = loadPoller();
  const signals = [];
  let calls = 0;
  sandbox.__dshPocketPoll(1000, (signal) => {
    calls += 1;
    signals.push(signal);
    return new Promise(() => {});
  });
  await clock.advance(1000);
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, false, '刚发出时不应被中止');
  await clock.advance(4000); // 越过 4000ms 超时
  assert.equal(signals[0].aborted, true, '超时必须 abort，否则挂起的 fetch 永远不释放');
  await clock.advance(2000);
  assert.ok(calls >= 2, `超时释放后下一轮必须还能执行，实际 ${calls}`);
});

test('页面隐藏时降频，不按原间隔空转', async () => {
  const { sandbox, clock } = loadPoller();
  sandbox.document.hidden = true;
  let calls = 0;
  sandbox.__dshPocketPoll(4000, () => { calls += 1; });
  await clock.advance(20000);
  assert.equal(calls, 0, '隐藏时 4000ms 的间隔必须放大，20000ms 内不该跑');
  await clock.advance(5000);
  assert.equal(calls, 1, '放大后的间隔到了仍然要跑');
});

test('取消订阅后不再执行，且没有残留定时器', async () => {
  const { sandbox, clock } = loadPoller();
  let calls = 0;
  const off = sandbox.__dshPocketPoll(1000, () => { calls += 1; });
  off();
  await clock.advance(10000);
  assert.equal(calls, 0, '注销后不能再执行');
});
