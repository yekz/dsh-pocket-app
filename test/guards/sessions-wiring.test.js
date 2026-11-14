// 结构守卫：会话快照端点与插件接线不能被后续合并静默拆掉。
// 背景：这个仓库出现过「某次合并把增量更新分支改坏」的回归（PITFALLS §5.4），
// 端点是跨 lib/proxy/service/index 四处的接线，缺一处就表现为「抽屉永远空」，
// 而单测各自都绿——所以单独用源码断言钉住。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('端点常量只在 lib/sessions.mjs 定义一次，proxy 引用它而不是硬编码', () => {
  const sessions = read('lib/sessions.mjs');
  assert.match(sessions, /export const SESSIONS_PATH = '\/__dsh-pocket\/sessions'/);
  assert.match(sessions, /export const SESSIONS_STREAM_PATH = '\/__dsh-pocket\/sessions\/stream'/);

  const proxy = read('lib/proxy.mjs');
  assert.match(proxy, /import \{[^}]*SESSIONS_PATH[^}]*\} from '\.\/sessions\.mjs'/, 'proxy 必须从 sessions.mjs 取常量');
  assert.equal(proxy.includes("'/__dsh-pocket/sessions'"), false, 'proxy 里不许硬编码端点路径（SSOT）');
});

test('插件把中枢接进代理：createSessionsHub → createPocketService → proxy 短路', () => {
  const index = read('lib/index.js');
  assert.match(index, /import \{[^}]*createSessionsHub[^}]*\} from '\.\/sessions\.mjs'/, 'index 必须 import 中枢工厂');
  assert.match(index, /createSessionsHub\(\{/, 'index 必须真的创建中枢');
  assert.match(index, /sessions: sessionsHub/, '中枢必须传给 createPocketService');
  assert.match(index, /sessionsHub\.touch\(\)/, 'session/event 必须触发快照刷新');

  const service = read('lib/service.mjs');
  assert.match(service, /sessions = null/, 'service 必须接收 sessions 选项');
  assert.match(service, /\.\.\.\(sessions \? \{ sessions \} : \{\}\)/, 'service 必须把中枢透传给代理');

  const proxy = read('lib/proxy.mjs');
  assert.match(proxy, /if \(sessions\) \{/, 'proxy 必须有本地短路分支');
  assert.match(proxy, /sessions\.handleRequest\(req, res\)/, 'proxy 必须把请求交给中枢');
});

test('壳侧的 Rust 端点常量与插件同值（跨语言 SSOT）', () => {
  const sessions = read('lib/sessions.mjs');
  const declared = sessions.match(/export const SESSIONS_PATH = '([^']+)'/)?.[1];
  assert.ok(declared, 'lib/sessions.mjs 必须声明 SESSIONS_PATH');

  const rust = read('app/src-tauri/src/lib.rs');
  const used = rust.match(/const SESSIONS_PATH: &str = "([^"]+)"/)?.[1];
  assert.equal(used, declared, 'Rust 拉快照的路径必须与插件端点一致，改了要两边一起改');
  assert.match(rust, /token=\{\}/, '壳没有 sessionKey，只能用 ?token=<PIN> 过鉴权');
});

test('中枢里的取数走宿主服务，且对老版本降级而不是抛错', () => {
  const index = read('lib/index.js');
  assert.match(index, /hostSessionsSource\(ctx\)/, 'index 必须用适配层接宿主，不自己拼取数逻辑');

  const sessions = read('lib/sessions.mjs');
  // 服务可以按需经 ctx.get() 解析（早期 apply 时宿主还没挂服务），也可以直接取属性；
  // 两种写法都算「走宿主服务」，但不能绕过适配层自己拼取数。
  assert.match(sessions, /svc\('sessionController'\)|ctx\?\.sessionController/, '会话列表来自宿主 sessionController');
  assert.match(sessions, /svc\('workspaceRegistry'\)|ctx\?\.workspaceRegistry/, '工作区与归档集合来自 workspaceRegistry');
  assert.match(sessions, /archivedSessionIds/, '归档过滤必须用注册表的归档集合');
  assert.equal(/archivedSessionIds[^\n]*\.push|archiveSession\(/.test(sessions), false, '插件不主动归档，只读');
});
