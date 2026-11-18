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

test('带 token 的请求只在没有 cookie 时补，否则上游 302 会打转', () => {
  const relay = read('app/src-tauri/android/native/LineRelay.kt');
  const proxy = read('lib/proxy.mjs');
  const kotlinCookie = /TOKEN_COOKIE = "([^"]+)"/.exec(relay);
  const proxyCookie = /const TOKEN_COOKIE = '([^']+)'/.exec(proxy);
  assert.ok(kotlinCookie && proxyCookie, '两边都要有 cookie 名常量');
  assert.equal(kotlinCookie[1], proxyCookie[1], '中继与代理的 cookie 名必须一致');
  // 上游对 ?token= 的回法是「种 cookie + 302 到干净地址」。每个请求都补 token，
  // 那个 302 就永远收敛不了——真机上是 ERR_TOO_MANY_REDIRECTS。
  assert.match(relay, /fun withToken\(path: String, token: String, hasCookie: Boolean\): String/);
  assert.match(relay, /if \(hasCookie \|\| token\.isEmpty\(\)\) \{/);
  assert.match(relay, /cookie\.contains\("\$TOKEN_COOKIE="\)/);
});

test('换线时把这台线路的口令写进回环口的 cookie', () => {
  const relay = read('app/src-tauri/android/native/LineRelay.kt');
  // 页面永远停在回环口，cookie 是这个 origin 唯一的凭据。换到另一台电脑还带着
  // 上一台的口令，上游只会回登录页。
  assert.match(relay, /private fun seedTokenCookie\(t: Target\)/);
  assert.match(relay, /CookieManager\.getInstance\(\)\s*\n\s*\.setCookie\("http:\/\/127\.0\.0\.1:\$port\/"/);
  assert.match(relay, /target = next\s*\n\s*seedTokenCookie\(next\)/);
});

test('页面停在回环口时，点开会话要自己把待办消费掉', () => {
  const lib = read('app/src-tauri/src/lib.rs');
  // 换线不导航 = 没有页面加载 = 没人消费 pending_sessions。缺这一步的后果是
  // 「抽屉里怎么点都是首页」，而不是点点没反应。
  const opens = lib.split('fn open_session_inner')[1]?.split('fn new_session_inner')[0] ?? '';
  assert.match(opens, /if page_on_relay\(app\) \{/);
  assert.match(opens, /pending_sessions\.remove\(&pending_key\)/);
  assert.match(opens, /view\.eval\(&open_session_js\(session_id\)\)/);
  const news = lib.split('fn new_session_inner')[1] ?? '';
  assert.match(news, /if page_on_relay\(app\) \{/);
  assert.match(news, /view\.eval\(&new_session_js\(workspace_id\)\)/);
});
