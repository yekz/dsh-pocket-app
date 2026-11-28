import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { nativeSource } from '../helpers/native-source.js';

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
const shell = nativeSource();

test('中继先试固定端口，端口值只能有一处', () => {
  assert.match(relay, /const val RELAY_PORT_A = \d{4,5}/, 'A 槽要有写死的端口常量');
  assert.match(relay, /const val RELAY_PORT_B = \d{4,5}/, 'B 槽要有写死的端口常量');
  // 每台电脑绑自己的固定口，端口数字各自只出现一次：散落的数字迟早对不上。
  for (const name of ['RELAY_PORT_A', 'RELAY_PORT_B']) {
    const port = relay.match(new RegExp(`const val ${name} = (\\d{4,5})`))?.[1];
    assert.ok(port, `${name} 里要有端口号`);
    // 注释里提数字是文档，不算散落；只看代码行（去掉 // 之后的部分）。
    const code = relay.split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
    const literals = code.match(new RegExp(`\\b${port}\\b`, 'g')) ?? [];
    assert.equal(literals.length, 1, `端口 ${port} 只该出现在常量定义里`);
  }
  assert.match(relay, /ServerSocket\(port,\s*\d+,\s*bindAddr\)/, '启动时先绑固定口');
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
  // 两个槽位的端口 Rust 与 Kotlin 必须逐一对应，否则页面会打在没起中继的口上。
  for (const [rustName, kotlinName] of [['RELAY_PORT_A', 'RELAY_PORT_A'], ['RELAY_PORT_B', 'RELAY_PORT_B']]) {
    const rustPort = new RegExp(`pub const ${rustName}: u16 = (\\d+);`).exec(lib);
    const kotlinPort = new RegExp(`const val ${kotlinName} = (\\d+)`).exec(kotlin);
    assert.ok(rustPort && kotlinPort, `${rustName} 两边都要有常量`);
    assert.equal(rustPort[1], kotlinPort[1], `${rustName} Rust 与 Kotlin 必须是同一个数`);
  }
  assert.match(lib, /fn relay_reachable\(ip: &str, port: u16\) -> bool/);
  assert.match(lib, /TcpStream::connect_timeout\(&addr, .*from_millis\(300\)\)/);
  assert.match(lib, /fn effective_relay_port\(\) -> u16/);
  assert.match(lib, /fn relay_port_for\(machine: &str\) -> u16/);
  assert.match(lib, /fn relay_addr_for\(machine: &str\)/);
  assert.match(lib, /relay_port_for\(&server\.id\)/);
});

test('带 token 的请求只在没有 cookie 时补，否则上游 302 会打转', () => {
  const relay = read('app/src-tauri/android/native/LineRelay.kt');
  const proxy = read('lib/proxy.mjs');
  const generated = read('app/src-tauri/android/native/GeneratedContracts.kt');
  const generatedJs = read('lib/generated/contracts.mjs');
  const kotlinCookie = /const val TOKEN_COOKIE: String = "([^"]+)"/.exec(generated);
  const jsCookie = /export const TOKEN_COOKIE = "([^"]+)"/.exec(generatedJs);
  assert.ok(kotlinCookie && jsCookie, '两端生成物都要有 cookie 名常量');
  assert.equal(kotlinCookie[1], jsCookie[1], '中继与代理的 cookie 名必须一致');
  assert.match(proxy, /import \{[^}]*\bTOKEN_COOKIE\b[^}]*\} from '\.\/generated\/contracts\.mjs'/, '代理必须引用生成常量');
  assert.match(relay, /GeneratedContracts\.TOKEN_COOKIE/, '中继必须引用生成常量');
  // 上游对 ?token= 的回法是「种 cookie + 302 到干净地址」。每个请求都补 token，
  // 那个 302 就永远收敛不了——真机上是 ERR_TOO_MANY_REDIRECTS。
  assert.match(relay, /fun withToken\(path: String, token: String, hasCookie: Boolean\): String/);
  assert.match(relay, /if \(\(hasCookie && !hop\) \|\| token\.isEmpty\(\)\) \{/,
    'cookie 在身上时摘 token，除非这一跳是握手第二跳');
  assert.match(relay, /cookie\.contains\("\$TOKEN_COOKIE="\)/);
  // 第二跳要重新种 cookie，代理靠 PIN 在同一个源里再发一次 Set-Cookie；
  // 跟着 cookie 一起摘掉就变成空转，页面停在过渡页反复刷新（2026-11-19 真机）。
  assert.match(relay, /val hop = kept\.any \{ it\.startsWith\("\$HANDSHAKE_HOP_PARAM="\) \}/);
});

test('换线时清掉回环口的凭据 cookie，不自己写口令', () => {
  const relay = read('app/src-tauri/android/native/LineRelay.kt');
  const proxy = read('lib/proxy.mjs');
  // 上游的 cookie 存的不是明文口令，是 sha256(口令:sessionKey)（proxy.mjs 的 cookieFor）。
  // 自己把明文写进去，authCheck 一个都对不上：页面停在登录页，几十次失败后还被限流锁
  // 60 秒——真机上就是这个现象。正确的做法是删掉 cookie，让 ?token= 那条路重新种一次。
  assert.match(proxy, /function cookieFor\(token, sessionKey\)/);
  assert.match(proxy, /createHash\('sha256'\)\.update\(`\$\{token\}:\$\{sessionKey\}`\)/);
  assert.match(relay, /private fun resetTokenCookie\(\)/);
  assert.match(relay, /"\$TOKEN_COOKIE=; Path=\/; Max-Age=0"/);
  assert.match(relay, /target = next\s*\n\s*resetTokenCookie\(\)/);
  assert.doesNotMatch(relay, /seedTokenCookie/, '不能自己往 cookie 里写口令');
});

test('只有没导航时点开会话才自己消费待办，避免和 on_page_load 抢', () => {
  const lib = read('app/src-tauri/src/lib.rs');
  // 竞态：connect_to 决定导航（page_on_relay 当时为假），待办留给 on_page_load；
  // 但它返回后页面已变成回环口，open_session_inner 再查 page_on_relay 就成真，
  // 于是把待办抢走、脚本打在即将销毁的旧页上（current=null），新页 on_page_load
  // 发现待办没了就只报「页面已打开」——会话永远停在 hero。
  // 所以判定必须用 connect_to 的实际导航结果（navigated），不是事后重查的页面地址。
  assert.match(lib, /did_navigate: Option<&mut bool>/, 'connect_to 要把导航结果回传');
  const opens = lib.split('fn open_session_inner')[1]?.split('fn new_session_inner')[0] ?? '';
  assert.match(opens, /let mut navigated = false/);
  assert.match(opens, /Some\(&mut navigated\)/);
  assert.match(opens, /if !navigated \{/);
  assert.match(opens, /pending_sessions\.remove\(&pending_key\)/);
  assert.match(opens, /view\.eval\(&open_session_js\(session_id, workspace\)\)/);
  const news = lib.split('fn new_session_inner')[1] ?? '';
  assert.match(news, /let mut navigated = false/);
  assert.match(news, /Some\(&mut navigated\)/);
  assert.match(news, /if !navigated \{/);
  assert.match(news, /view\.eval\(&new_session_js\(workspace_id\)\)/);
  // connect_to 真的导航了才回 true——标志必须在 open_view 之后写。
  const conn = lib.split('pub(crate) fn connect_to(')[1]?.split('/// 后台轮询')[0] ?? '';
  assert.match(conn, /if let Some\(flag\) = did_navigate \{\s*\*flag = true;\s*\}/);
});
