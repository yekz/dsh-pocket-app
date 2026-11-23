import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

// 本地回环中继（LineRelay）的两种「卡死」以及它们的兜底。
//
// 起因（2026-11-18 真机）：开关 Wi-Fi 后页面里的会话消息流停住不动，抽屉也长时间停在
// 「切换中」。根因两处：
//   1. 中继只给上游设了连接超时，没有读超时。SSE / WebSocket 升级之后线程阻塞在
//      `uin.read()` 上；Wi-Fi 断了，旧 TCP 既不 RST 也不 FIN，读永远不返回。页面收不到
//      EOF 就不会重连，流就停在那里。
//   2. `dropConnections()` 只关页面侧 socket。关页面侧唤得醒 `cin.read`，唤不醒阻塞在
//      上游读的线程——所以即使换线换了转发目标，那条线程还挂着。
//
// 定死：中继要有读超时（空闲太久就关双端，让页面读到 EOF 自己重连），换网时也要主动
// 断掉在跑连接，不许把「网络已经换了」这件事留给下一次数据包。

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

const relay = read('app/src-tauri/android/native/LineRelay.kt');
const shell = nativeSource();
const bridge = read('app/src-tauri/src/native_bridge.rs');

test('上游空闲太久要自己断，不能永远阻塞在 read 上', () => {
  assert.match(relay, /READ_TIMEOUT_MS\s*=\s*\d+/, '要有上游读超时常量');
  assert.match(relay, /lastActivity|lastReadAt|lastByteAt/, '要记最后一次有字节的时刻');
  // 意图是「空闲时长 = 当前时刻 − 最后一次活动时刻」；具体取时刻的函数叫什么、
  // 是否先落一个临时变量，都是实现自由。
  assert.match(relay, /idle\s*=\s*now\s*-\s*link\.lastReadAt/, '空闲时长按当前时刻减最后一次活动算');
  assert.match(relay, /idle\s*>\s*READ_TIMEOUT_MS/, '空闲超过读超时就动手');
});

test('读超时要把两端都关掉，页面才收得到 EOF', () => {
  // 只关一侧等于没关：阻塞在读上的那侧不会醒。
  assert.match(relay, /fun closeBoth/, '要有一个「关双端」的动作，超时与换网共用');
  assert.match(relay, /closeBoth\(/, '超时路径要走到它');
});

test('dropConnections 要连上游一起关', () => {
  const fn = relay.slice(relay.indexOf('fun dropConnections'));
  const body = fn.slice(0, 900);
  assert.match(body, /upstream|up\b/, 'dropConnections 要能摸到上游');
  assert.match(relay, /liveUpstreams|upstreams\s*=\s*(mutableSetOf|HashSet|Collections)/, '在跑的上游要登记下来');
});

test('换网时主动断连，不等下一次数据包', () => {
  assert.match(bridge, /networkRev/, '状态里要带上网络代号');
  assert.match(shell, /networkRev/, '原生壳要读网络代号');
  const apply = shell.slice(shell.indexOf('private fun applyRelayTarget'));
  // 断连动作挪进 LineRelay 的延后入口：导航首请求并发时立刻断会让过渡页拿到零字节。
  // 这里只要求「登记延后断连」，真正的 dropConnectionsAll 在 LineRelay 的 flush / 兜底两处执行。
  assert.match(apply.slice(0, 1200), /scheduleDropAfterNav\(\)/,
    '网络代号变了要登记延后断连（多机断全部实例）');
  assert.match(relay, /fun scheduleDropAfterNav/, 'LineRelay 要有登记延后断连的入口');
  assert.match(relay, /dropConnectionsAll\(\)/, '延后入口最终要真的断掉全部实例');
});
