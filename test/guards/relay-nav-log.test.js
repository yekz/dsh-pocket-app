import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// 用户报「卡在某个页面」时，日志里必须能看出页面请求了哪条地址、回来什么状态、
// 代理有没有回握手过渡页。没有这三样，任何修复都只能靠猜（2026-11-19 真机复现）。

const relay = readFileSync('app/src-tauri/android/native/LineRelay.kt', 'utf8');

test('页面导航要记进应用内日志，不是只走 logcat', () => {
  assert.match(relay, /private fun note\(message: String\)/, '缺 note 助手');
  assert.match(relay, /shell\.logWrite/, '日志必须经 shell.logWrite 进诊断面板');
});

test('只记页面级导航，静态资源与 API 不刷屏', () => {
  assert.match(relay, /private fun isNav\(head: Head\): Boolean/);
  assert.match(relay, /head\.path\.startsWith\("\/plugins\/"\)/, '插件包不算导航');
  assert.match(relay, /sec-fetch-dest/, '优先用 sec-fetch-dest 判导航');
});

test('导航日志要带响应状态与握手指标', () => {
  assert.match(relay, /\[nav\] ← \$\{resp\.status\}/, '必须记状态码');
  assert.match(relay, /x-dsh-pocket-handshake/, '必须记代理自己的握手指标，卡住时靠它分辨');
  assert.match(relay, /\[nav\] → http:\/\/\$ip:\$port/, '必须记请求的本地地址');
});

test('线路没就绪、连不上也要留一条导航记录', () => {
  assert.match(relay, /\[nav\] 线路尚未就绪/);
  assert.match(relay, /\[nav\] 线路连不上/);
});
