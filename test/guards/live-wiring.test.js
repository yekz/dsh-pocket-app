// 结构守卫：底栏计数端点与插件接线不能被后续合并静默拆掉。
// 背景同 sessions-wiring：这是跨 lib/live → index → service → proxy 四处 + 壳里一次轮询的接线，
// 缺一处就表现为「底栏中间永远不出现数字」，而各模块单测各自都绿。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('端点常量只在 lib/live.mjs 定义一次，proxy 引用它而不是硬编码', () => {
  const live = read('lib/live.mjs');
  assert.match(live, /export const LIVE_PATH = '\/__dsh-pocket\/live'/);

  const proxy = read('lib/proxy.mjs');
  assert.match(proxy, /import \{ LIVE_PATH \} from '\.\/live\.mjs'/, 'proxy 必须从 live.mjs 取常量');
  assert.equal(proxy.includes("'/__dsh-pocket/live'"), false, 'proxy 里不许硬编码端点路径（SSOT）');
});

test('插件把中枢接进代理：createLiveHub → createPocketService → proxy 短路', () => {
  const index = read('lib/index.js');
  assert.match(index, /import \{[^}]*createLiveHub[^}]*\} from '\.\/live\.mjs'/, 'index 必须 import 中枢工厂');
  assert.match(index, /createLiveHub\(\{/, 'index 必须真的创建中枢');
  assert.match(index, /live: liveHub/, '中枢必须传给 createPocketService');
  assert.match(index, /syncBus\.request\(\{ kind: 'live'/, 'session/event 必须经总线让计数缓存失效');
  assert.match(index, /liveHub\.stop\?\.\(\)/, '卸载时必须停掉中枢');

  const service = read('lib/service.mjs');
  assert.match(service, /live = null/, 'service 必须接收 live 选项');
  assert.match(service, /\.\.\.\(live \? \{ live \} : \{\}\)/, 'service 必须把中枢透传给代理');

  const proxy = read('lib/proxy.mjs');
  assert.match(proxy, /if \(live\) \{/, 'proxy 必须有本地短路分支');
  assert.match(proxy, /live\.handleRequest\(req, res\)/, 'proxy 必须把请求交给中枢');
});

test('壳侧地址栏与插件端点同值（跨语言 SSOT）', () => {
  const declared = read('lib/live.mjs').match(/export const LIVE_PATH = '([^']+)'/)?.[1];
  assert.ok(declared, 'lib/live.mjs 必须声明 LIVE_PATH');

  const rust = read('app/src-tauri/src/lib.rs');
  assert.ok(rust.includes(declared), '底栏轮询的路径必须与插件端点一致，改了要两边一起改');
  assert.match(rust, /__pocket_live_todo/, '底栏要有任务数的落点');
  assert.match(rust, /__pocket_live_agent/, '底栏要有子代理数的落点');
});

test('取数走宿主投影，且对老宿主降级而不是抛错', () => {
  const index = read('lib/index.js');
  assert.match(index, /hostLiveSource\(ctx\)/, 'index 必须用适配层接宿主，不自己拼取数逻辑');

  const live = read('lib/live.mjs');
  // 取法两种都算数：直接在适配层里 svc('sessionQuery')，或走共用的 serviceOf(ctx) 助手。
  assert.match(live, /\('sessionQuery'\)/, '任务与子代理目录来自 sessionQuery 的完整投影');
  assert.match(live, /projectionMode: 'all'/, '不读完整投影就拿不到 todos');
  assert.match(live, /svc\('agents'\)/, '运行态必须取 agents 服务的 status（与会话列表同源）');
  assert.match(live, /Symbol\.dispose/, 'observeSession 是租约，必须释放');
  assert.equal(/archivedSessionIds|archiveSession\(/.test(live), false, '计数只读，不碰归档');
});

// 当前会话 id 只认宿主的持久化键，且只读一处。改坏的表现是「底栏胶囊整颗不出现」，
// 而端点、投影、接线全都正常——只看后端读数查不出来。
test('当前会话来自宿主持久化的键，且只读一处', () => {
  const rust = read('app/src-tauri/src/lib.rs');
  const readOnce = "localStorage.getItem('dsh.sessions.current')";
  const hits = rust.split(readOnce).length - 1;
  assert.equal(hits, 1, '宿主 localStorage 键是跨版本契约，只能在一处读，改了要一起改');
  assert.match(rust, /JSON\.parse\(raw\)/, '读出来是 {"sessionId":…}，要解析');
});

