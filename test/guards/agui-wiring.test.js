// 结构守卫：AG-UI run 端点是跨 lib / Rust / 本地页三处的接线。
// 路径写死在三处，任何一处漂移都表现为「原生聊天一直转圈、没有任何事件」，
// 而各处单测各自都绿——所以单独用源码断言钉住跨语言同值。
// 参照 test/guards/sessions-wiring.test.js 的写法。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('AG-UI run 端点跨语言同值：插件 / Rust 转发 / 本地页 shim', () => {
  const plugin = read('lib/agui.mjs');
  const declared = plugin.match(/export const AGUI_RUN_PATH = '([^']+)'/)?.[1];
  assert.ok(declared, 'lib/agui.mjs 必须声明 AGUI_RUN_PATH');

  // Rust 转发端：白名单常量与插件端点同值（shell.viewMode 之外只有这一条 POST）。
  const rust = read('app/src-tauri/src/lib.rs');
  const rustPath = rust.match(/const AGUI_RUN_PATH: &str = "([^"]+)"/)?.[1];
  assert.equal(rustPath, declared, 'Rust 的 AGUI_RUN_PATH 必须与插件端点一致');

  // 本地页 shim 与 chat-config 两处也要落在同一路径上。
  const shim = read('app/src/ipc-fetch.js');
  const shimPath = shim.match(/const AGUI_PREFIX = '([^']+)'/)?.[1];
  assert.ok(shimPath, 'ipc-fetch.js 必须声明 AGUI_PREFIX 白名单');
  assert.ok(declared.startsWith(shimPath), 'ipc-fetch 的白名单必须覆盖插件 AG-UI 端点');

  const cfg = read('app/src/chat-config.js');
  const cfgPath = cfg.match(/AGUI_RUN_PATH = '([^']+)'/)?.[1];
  assert.equal(cfgPath, declared, 'chat-config 的 AGUI_RUN_PATH 必须与插件端点一致');
});

test('插件把 AG-UI 中枢接进代理：createAguiHub → service → proxy 短路', () => {
  const index = read('lib/index.js');
  assert.match(index, /import \{[^}]*createAguiHub[^}]*\} from '\.\/agui\.mjs'/, 'index 必须 import AG-UI 中枢工厂');
  assert.match(index, /createAguiHub\(\{/, 'index 必须真的创建 AG-UI 中枢');
  assert.match(index, /loadHistory: createHistoryLoader\(ctx\)/, '中枢必须注入历史回放加载器');
  assert.match(index, /agui: aguiHub/, '中枢必须传给 createPocketService');

  const service = read('lib/service.mjs');
  assert.match(service, /agui = null/, 'service 必须接收 agui 选项');
  assert.match(service, /\.\.\.\(agui \? \{ agui \} : \{\}\)/, 'service 必须把中枢透传给代理');

  const proxy = read('lib/proxy.mjs');
  assert.match(proxy, /if \(agui && pathnameOf\(req\.url\) === AGUI_RUN_PATH\)/, 'proxy 必须有 AG-UI 本地短路分支');
  assert.match(proxy, /agui\.handleRequest\(req, res\)/, 'proxy 必须把请求交给 AG-UI 中枢');
});
