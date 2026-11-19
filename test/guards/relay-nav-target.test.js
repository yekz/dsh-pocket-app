import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('导航请求现问一次转发目标，不吃异步推送的旧值', () => {
  // 换电脑时 Rust 先改 active 再导航，而 pocket://status 是异步到 Kotlin 的。
  // 导航比状态先到时用旧目标，就会把上一台电脑的页面取回来，随后被断掉 → 卡几秒再跳首页。
  const relay = read('app/src-tauri/android/native/LineRelay.kt');
  assert.match(relay, /val t = if \(nav\) refreshTarget\(\) else currentTarget\(\)/,
    '导航必须同步刷新目标');
  const fn = relay.slice(relay.indexOf('private fun refreshTarget()'));
  // SSOT 收敛后统一从权威 shell.navState 取（派生 lineRelay），不再是线路状态 shell.status；
  // 两者都是「同步问壳要当前目标」，意图不变，只是来源换到唯一权威。
  assert.match(fn.slice(0, 500), /callSync\("shell\.navState"\)/, '同步问壳要权威目标');
  assert.match(fn.slice(0, 500), /setTarget\(relay\.toString\(\)\)/, '取到就换目标');
});

test('换电脑后旧页面的连接要跟着断', () => {
  // 不关的话，上一台电脑的 SSE / WebSocket 还挂着，页面看着像卡住。
  const relay = read('app/src-tauri/android/native/LineRelay.kt');
  assert.match(relay, /if \(nav\) closeOthers\(link\)/, '导航这拍清掉别人的连接');
  const fn = relay.slice(relay.indexOf('private fun closeOthers('));
  assert.match(fn.slice(0, 300), /if \(link !== keep\) closeBoth\(link\)/, '只留正在处理的这条');
});
