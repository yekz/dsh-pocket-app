// 归档端点跨四层接线守卫：lib 定义 → proxy 短路 → Rust 桥 → Kotlin 调用。
// 任一层断开，真机症状都是「右滑行消失、一刷新又回来」，编译却全绿。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const archive = read('lib/archive.mjs');
const proxy = read('lib/proxy.mjs');
const index = read('lib/index.js');
const service = read('lib/service.mjs');
const rust = read('app/src-tauri/src/lib.rs');
const bridge = read('app/src-tauri/src/native_bridge.rs');
const shell = nativeSource();

test('路径只有一处定义，代理与 Rust 都引用同一值', () => {
  assert.match(archive, /export const ARCHIVE_PATH = '\/__dsh-pocket\/archive'/);
  assert.match(proxy, /import \{ ARCHIVE_PATH \} from '\.\/archive\.mjs'/);
  assert.match(rust, /const ARCHIVE_PATH: &str = "\/__dsh-pocket\/archive"/);
  assert.match(proxy, /archivePath === ARCHIVE_PATH/);
  assert.match(rust, /fn archive_url\(base: &str, pin: &str\)/);
  assert.match(rust, /ARCHIVE_PATH, urlencode\(pin\.trim\(\)\)/);
});

test('归档短路排在统一鉴权之后：不带 PIN 的写请求进不来', () => {
  const authAt = proxy.indexOf('authCheck(req, acceptedTokens, sessionKey)');
  const archiveAt = proxy.indexOf('if (archive) {');
  assert.ok(authAt > 0 && archiveAt > authAt, '归档端点必须在 authCheck 之后短路');
  assert.match(proxy, /统一 authCheck 已过/);
  assert.match(archive, /if \(String\(req\?\.method \?\? 'GET'\)\.toUpperCase\(\) !== 'POST'\)/, '只收 POST');
});

test('插件把宿主注册表和会话中枢接到归档 handler', () => {
  assert.match(index, /import \{ createArchiveHandler \} from '\.\/archive\.mjs'/);
  assert.match(index, /archive = internals\.archive \?\? createArchiveHandler\(\{/);
  assert.match(index, /touch: \(\) => syncBus\.request\(\{ kind: 'sessions', reason: 'archive' \}\)/, '归档成功要经总线重算会话快照');
  assert.match(index, /^\s+archive,$/m, '归档 handler 要传给 service');
  assert.match(service, /archive = null/);
  assert.match(service, /\.\.\.\(archive \? \{ archive \} : \{\}\)/);
});

test('Rust 桥按机器选线并带 PIN POST，Kotlin 不再注入页面 JS', () => {
  assert.match(bridge, /"shell\.archive" => Some\(Method::Archive\)/);
  assert.match(bridge, /Method::Archive => \{/);
  assert.match(rust, /pub\(crate\) fn archive_session_on_server\(/);
  assert.match(rust, /sessions_candidates\(server, statuses\.get\(&server\.id\)\)/, '和拉快照共用线路选择');
  assert.match(shell, /NativeShellBridge\.submit\("shell\.archive", params\)/);
  assert.doesNotMatch(shell, /globalThis\.__dshPocketArchiveSession/, '原生模式页面没加载，不能靠页面钩子');
});
