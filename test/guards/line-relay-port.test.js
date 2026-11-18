import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/**
 * 中继口要固定下来，否则每次冷启动缓存全丢。
 *
 * 页面 origin 就是 `http://127.0.0.1:<中继口>`。WebView 的 HTTP 缓存按 origin 分区，
 * 端口每次随机 = 每次冷启动都是新 origin = 上一次下载的插件 bundle 全部作废。
 * 实测首屏要拉 55 个插件的 client bundle（未压缩 23.9 MB，gzip 后约 7.5 MB），
 * 中转出口只有 2.7 Mbps 时这就是二十几秒的流量——缓存能不能复用，直接决定首屏。
 *
 * 所以：先试固定端口，被占再退回随机，并把「这次没复用缓存」说清楚。
 */

const root = new URL('../../', import.meta.url);
const read = (p) => {
  try {
    return readFileSync(new URL(p, root), 'utf8');
  } catch {
    return '';
  }
};

const relay = read('app/src-tauri/android/native/LineRelay.kt');
const shell = read('app/src-tauri/android/native/NativeShell.kt');

test('中继先试固定端口，端口值只能有一处', () => {
  assert.match(relay, /private const val PREFERRED_PORT = \d{4,5}/, '要有一个写死的端口常量');
  assert.match(relay, /ServerSocket\(PREFERRED_PORT,/, '启动时先绑这个端口');
  // 只许在常量处出现一次端口字面量：散落的数字迟早对不上
  const port = relay.match(/PREFERRED_PORT = (\d{4,5})/)?.[1];
  assert.ok(port, '常量里要有端口号');
  const literals = relay.match(new RegExp(`\\b${port}\\b`, 'g')) ?? [];
  assert.equal(literals.length, 1, `端口 ${port} 只该出现在常量定义里`);
});

test('固定端口被占时退回系统分配，不能因此起不来', () => {
  const start = relay.slice(relay.indexOf('fun start(): Int'));
  assert.match(start, /catch \([^)]*\)/, '绑定失败要有兜底');
  assert.match(start, /ServerSocket\(0,/, '退回到 let-the-kernel-pick 的写法');
});

test('这次是否复用了缓存要能问出来、也要能说清楚', () => {
  assert.match(relay, /fun steady\(\): Boolean/, '壳要知道端口是不是固定的');
  assert.match(shell, /LineRelay\.steady\(\)/, '启动后要读一次');
  assert.match(shell, /缓存/, '端口退回随机时要提示这次缓存不复用');
});

test('端口没送到 Rust 时，靠连一下默认端口兜住', () => {
  const lib = read('app/src-tauri/src/lib.rs');
  const kotlin = read('app/src-tauri/android/native/LineRelay.kt');
  // 桥的时序靠不住：壳先起、桥后就绪时那次提交会丢。数字丢了可以再测，
  // 端口丢了只能靠连一下——所以 Rust 必须自己判断中继能不能用。
  const rustPort = /pub const RELAY_PORT: u16 = (\d+);/.exec(lib);
  const kotlinPort = /PREFERRED_PORT = (\d+)/.exec(kotlin);
  assert.ok(rustPort && kotlinPort, '两边都要有端口常量');
  assert.equal(rustPort[1], kotlinPort[1], 'Rust 与 Kotlin 的端口必须是同一个数');
  assert.match(lib, /fn relay_reachable\(port: u16\) -> bool/);
  assert.match(lib, /TcpStream::connect_timeout\(&addr, .*from_millis\(300\)\)/);
  assert.match(lib, /fn effective_relay_port\(\) -> u16/);
  assert.match(lib, /view_entry_with\(effective_relay_port\(\), server, channel, tailcat_base\)/);
  assert.match(lib, /let port = effective_relay_port\(\);/);
});
