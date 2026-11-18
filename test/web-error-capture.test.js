// 代理注入的网页错误捕获器（WEB_ERROR_CAPTURE）行为测试：
// release WebView 吞 console，首页/远程 DSH 页的 JS 错误不写进 native_log，
// 真机上就是「页面坏了，诊断日志页却干净」。这个捕获器把三类错误经
// PocketUI.logWrite 写进 native_log，统一带 [WEB] 标记便于在日志页筛。
//
// 用 node:vm 模拟浏览器 window / console / PocketUI，执行注入的 script 体。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';

const { WEB_ERROR_CAPTURE, DEFAULT_INJECT } = await import('../lib/proxy.mjs');

/** 提取 script 体（vm 只接受纯 JS）。 */
function scriptBody() {
  return WEB_ERROR_CAPTURE.match(/<script[^>]*>([\s\S]*)<\/script>/)?.[1] ?? WEB_ERROR_CAPTURE;
}

/** 建一个最小浏览器上下文：事件监听表 + PocketUI.logWrite 记录器。 */
function makeContext(withBridge = true) {
  const listeners = {};
  const written = [];
  const origErrors = [];
  const ctx = {
    console: {
      error(...args) { origErrors.push(args.map(String).join(' ')); },
      log() {}, warn() {},
    },
    String, Error, JSON,
  };
  ctx.window = {
    addEventListener(type, fn) { (listeners[type] ??= []).push(fn); },
    PocketUI: withBridge ? {
      logWrite(level, msg) { written.push({ level, msg }); },
    } : undefined,
  };
  ctx.self = ctx.window;
  ctx.fire = (type, event) => (listeners[type] ?? []).forEach(fn => fn(event));
  ctx.written = written;
  ctx.origErrors = origErrors;
  runInNewContext(scriptBody(), ctx);
  return ctx;
}

test('DEFAULT_INJECT 含网页错误捕获器，且带判重标记', () => {
  assert.ok(DEFAULT_INJECT.includes('data-dsh-pocket-error-capture="1"'), '注入链里含捕获器');
  assert.ok(DEFAULT_INJECT.includes(WEB_ERROR_CAPTURE), 'DEFAULT_INJECT 拼进了 WEB_ERROR_CAPTURE');
});

test('捕获三类错误：window error / unhandledrejection / console.error', () => {
  const cap = scriptBody();
  assert.match(cap, /addEventListener\(['"]error['"]/, '抓 window error');
  assert.match(cap, /addEventListener\(['"]unhandledrejection['"]/, '抓未处理拒绝');
  assert.match(cap, /console\.error\s*=/, '包 console.error');
  assert.ok(cap.includes('[WEB]'), '统一带 [WEB] 标记');
});

test('运行时异常：error 事件带 message → 写 [WEB] error', () => {
  const ctx = makeContext();
  ctx.fire('error', { message: 'boom', error: new Error('boom'), filename: 'app.js', lineno: 42 });
  assert.equal(ctx.written.length, 1, '写了一条');
  assert.equal(ctx.written[0].level, 'error');
  assert.match(ctx.written[0].msg, /^\[WEB\] error/, '带类型前缀');
  assert.match(ctx.written[0].msg, /app\.js.*42/, '带出错位置');
});

test('资源加载失败：error 事件无 message 但有 target.src → 写 [WEB] resource failed', () => {
  const ctx = makeContext();
  ctx.fire('error', { target: { src: 'http://x/broken.js' } });
  assert.equal(ctx.written.length, 1, '写了一条');
  assert.match(ctx.written[0].msg, /resource failed/, '标记为资源失败');
  assert.match(ctx.written[0].msg, /broken\.js/, '带资源 URL');
});

test('未处理 Promise 拒绝：写 reason', () => {
  const ctx = makeContext();
  ctx.fire('unhandledrejection', { reason: new Error('rejected-no-catch') });
  assert.equal(ctx.written.length, 1, '写了一条');
  assert.match(ctx.written[0].msg, /\[WEB\] unhandledrejection/, '带类型前缀');
  assert.match(ctx.written[0].msg, /rejected-no-catch/, '带 reason');
});

test('console.error：既写日志，也保留原 console.error 行为', () => {
  const ctx = makeContext();
  // 取注入后包过的 console.error（vm 里 console 是同一个对象）
  const wrapped = ctx.console.error || (() => {});
  // script 体里的 console.error 挂在 ctx.console 上
  runInNewContext('console.error("via console")', ctx);
  assert.equal(ctx.origErrors.length, 1, '原 console.error 仍被调用一次');
  assert.match(ctx.origErrors[0], /via console/);
  assert.equal(ctx.written.length, 1, '写了一条日志');
  assert.match(ctx.written[0].msg, /\[WEB\] console\.error/, '带类型前缀');
});

test('没有 PocketUI 桥时静默跳过，不抛错', () => {
  const ctx = makeContext(false);
  assert.doesNotThrow(() => {
    ctx.fire('error', { message: 'no bridge', error: new Error('no bridge') });
    runInNewContext('console.error("no bridge")', ctx);
  }, '无桥时不能抛错');
  assert.equal(ctx.written.length, 0, '没写任何日志');
});
