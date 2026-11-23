import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('导航请求现问一次转发目标，不吃异步推送的旧值', () => {
  // 换电脑时 Rust 先改 active 再导航，而 pocket://status 是异步到 Kotlin 的。
  // 导航比状态先到时用旧目标，就会把上一台电脑的页面取回来，随后被断掉 → 卡几秒再跳首页。
  const relay = read('app/src-tauri/android/native/LineRelay.kt');
  assert.match(relay, /val t = if \(nav\) refreshTarget\(\) else currentTarget\(\)/,
    '导航必须同步刷新目标');
  const fn = relay.slice(relay.indexOf('private fun refreshTarget()'));
  // 只在本函数体内找，不用固定字符数窗口：CRLF 会让 500 字符截断在 setTarget 中途。
  const body = fn.slice(0, fn.indexOf('\n  }'));
  // SSOT 收敛后统一从权威 shell.navState 取（派生 lineRelay），不再是线路状态 shell.status；
  // 两者都是「同步问壳要当前目标」，意图不变，只是来源换到唯一权威。
  assert.match(body, /callSync\("shell\.navState"\)/, '同步问壳要权威目标');
  assert.match(body, /setTarget\(relay\.toString\(\)\)/, '取到就换目标');
});

test('换电脑后旧页面的连接要跟着断，但不能在请求处理中途关别人的连接', () => {
  // 不关的话，上一台电脑的 SSE / WebSocket 还挂着，页面看着像卡住。
  // 但「断」必须发生在换目标的那一刻（Kotlin 的 applyNav），不能塞在 serve 循环里：
  // Chrome 会预先开好一条空闲连接，过渡页的 meta refresh 正好复用它，我们在它复用
  // 之前把连接关掉，页面就拿到零字节，报 net::ERR_EMPTY_RESPONSE——所有会话都打不开。
  const relay = read('app/src-tauri/android/native/LineRelay.kt');
  const shell = nativeSource();
  assert.doesNotMatch(relay, /if \(nav\) closeOthers\(link\)/, '导航处理中途不许关别人的连接');
  assert.match(relay, /fun dropConnections\(\)/, '要有一条「全部断开」的显式入口');
  const fn = relay.slice(relay.indexOf('fun dropConnections()'));
  assert.match(fn.slice(0, 400), /closeBoth\(link\)/, '页面侧与上游一起关');
  assert.match(shell, /if \(instance\.setTarget\(relay\.toString\(\)\)\) LineRelay\.scheduleDropAfterNav\(\)/,
    '换目标时登记延后断连，不在首屏导航那一拍关连接');
});
