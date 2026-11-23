// 冷启动 ERR_EMPTY_RESPONSE 回归：目标切换不许与首个导航请求并发断连接。
// 0.3.194 只删了 serve() 里的 closeOthers，事件路径 applyNav 立刻 dropConnectionsAll
// 仍会在导航那一拍关掉 Chrome 预开的连接，页面拿到零字节。修法是「登记待断，响应写完再断」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('导航目标变化只登记待断，首个导航响应写完才断旧连接', () => {
  const shell = nativeSource();
  const relay = read('app/src-tauri/android/native/LineRelay.kt');

  // 事件路径 1：applyNav。setTarget 变化后只登记，不能立刻 dropConnectionsAll。
  const navFn = shell.slice(shell.indexOf('private fun applyNav(raw: String)'));
  const navBody = navFn.slice(0, navFn.indexOf('\n  }'));
  assert.match(navBody, /LineRelay\.scheduleDropAfterNav\(\)/, 'applyNav 必须登记延后断连');
  assert.doesNotMatch(navBody, /dropConnectionsAll\(\)/, 'applyNav 里不许立刻断连接');

  // 事件路径 2：applyRelayTarget。status 与 nav 同一次点击一起下发，
  // 若它抢在导航前断连接，同样的零字节竞态会回来。
  const statusFn = shell.slice(shell.indexOf('private fun applyRelayTarget(raw: String)'));
  const statusBody = statusFn.slice(0, statusFn.indexOf('\n  }'));
  assert.doesNotMatch(statusBody,
    /if \(relay != null && instance\.setTarget\(relay\.toString\(\)\)\) \{\s*drop = true/,
    'status 事件里换目标不许立刻断连接');

  // LineRelay 要有「登记」与「消费」两个入口。
  assert.match(relay, /fun scheduleDropAfterNav\(\)/, 'LineRelay 要有登记待断的入口');
  assert.match(relay, /DROP_FALLBACK_MS/, '一直没导航时要有定时兜底，不能让旧连接永久挂着');
  assert.match(relay, /fun dropConnectionsExcept\(except: java\.net\.Socket\)/,
    '断连要排除当前导航连接，避免关掉刚 flush 的 socket');
  assert.match(relay, /fun maybeFlushDropAfterNav\(nav: Boolean, currentClient: java\.net\.Socket\)/,
    'LineRelay 要有消费待断的入口，且排除当前导航连接');

  // serve() 必须在写完响应之后才消费待断标记。
  const serve = relay.slice(relay.indexOf('private fun serve(link: Link)'), relay.indexOf('private fun pipeBoth('));
  const flushAt = serve.indexOf('maybeFlushDropAfterNav(nav, client)');
  const lastBodyFlush = serve.lastIndexOf('cout.flush()');
  assert.ok(flushAt >= 0, 'serve 必须消费待断标记');
  assert.ok(flushAt > lastBodyFlush, '断连必须发生在响应 flush 之后');
});
