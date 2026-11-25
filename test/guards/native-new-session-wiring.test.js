// 原生加号跨四层接线守卫：lib 端点 → proxy 鉴权后短路 → Rust 桥 → Kotlin 收抽屉进会话。
// 任一层断开，真机症状都是「点了没反应」，而编译与老守卫全绿。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const mod = read('lib/native-new-session.mjs');
const proxy = read('lib/proxy.mjs');
const index = read('lib/index.js');
const service = read('lib/service.mjs');
const rust = read('app/src-tauri/src/lib.rs');
const bridge = read('app/src-tauri/src/native_bridge.rs');
const shell = nativeSource();

test('路径只有一处定义，代理与 Rust 都引用同一值', () => {
  assert.match(mod, /export const NEW_SESSION_PATH = '\/__dsh-pocket\/native\/new-session'/);
  assert.match(proxy, /import \{ NEW_SESSION_PATH \} from '\.\/native-new-session\.mjs'/);
  assert.match(rust, /const NEW_SESSION_PATH: &str = "\/__dsh-pocket\/native\/new-session"/);
  assert.match(proxy, /nativeNewSessionPath === NEW_SESSION_PATH/);
  assert.match(rust, /fn new_session_url\(base: &str, pin: &str\)/);
  assert.match(rust, /NEW_SESSION_PATH, urlencode\(pin\.trim\(\)\)/);
});

test('建会话端点排在统一鉴权之后，只接受 POST', () => {
  const authAt = proxy.indexOf('authCheck(req, acceptedTokens, sessionKey)');
  const endpointAt = proxy.indexOf('if (nativeNewSession) {');
  assert.ok(authAt > 0 && endpointAt > authAt, '建会话是写操作，必须在 authCheck 之后短路');
  assert.match(mod, /if \(String\(req\?\.method \?\? 'GET'\)\.toUpperCase\(\) !== 'POST'\)/);
});

test('插件把宿主 sessionController 接到建会话 handler', () => {
  assert.match(index, /import \{ createNewSessionHandler \} from '\.\/native-new-session\.mjs'/);
  assert.match(index, /createNewSessionHandler\(\{/);
  assert.match(index, /sessionController/, '宿主 create 是新建会话的唯一实现');
  assert.match(index, /^\s+nativeNewSession,$/m, 'handler 要传给 service');
  assert.match(service, /nativeNewSession = null/);
  assert.match(service, /\.\.\.\(nativeNewSession \? \{ nativeNewSession \} : \{\}\)/);
});

test('Rust 原生模式走插件端点拿 id，不再靠页面注入', () => {
  assert.match(rust, /pub\(crate\) fn new_session_on_server\(/);
  assert.match(rust, /sessions_candidates\(server, statuses\.get\(&server\.id\)\)/, '和拉会话共用线路选择');
  const fn = rust.slice(rust.indexOf('pub(crate) fn new_session_inner('), rust.indexOf('pub(crate) fn new_session_inner(') + 900);
  assert.match(fn, /SUPPRESS_WEB_NAV\.load\(Ordering::Relaxed\)/, '原生模式判据必须是导航抑制');
  assert.match(fn, /new_session_on_server\(shared, id, workspace_id, agent_preset\)/, '原生模式直接建会话并带上模式');
  assert.doesNotMatch(fn, /new_session_js\(/, '原生分支不许再往本地页注入 DSH 钩子脚本');
});

test('Rust 桥把新会话 id 回给 Kotlin，Kotlin 收抽屉并进新会话', () => {
  const bridgeFn = bridge.slice(bridge.indexOf('Method::NewSession => {'), bridge.indexOf('Method::NewSession => {') + 700);
  assert.match(bridgeFn, /"sessionId": sid/, '桥回包必须带 sessionId');
  const fn = shell.slice(shell.indexOf('override fun newSession('), shell.indexOf('override fun newSession(') + 2600);
  assert.match(fn, /closeDrawer\(\)/, '点了加号要先收抽屉');
  assert.match(fn, /openSessionInMode\(/, '然后按新会话 id 打开原生聊天页');
  assert.match(fn, /sessionId/, '要用桥回包里的新会话 id');
});

test('安全待验证项已在待办登记', () => {
  const todo = read('docs/待办.md');
  assert.match(todo, /新建会话端点鉴权复核/);
});

test('模式 preset 从抽屉浮窗一路传到宿主 create', () => {
  assert.match(mod, /export function validAgentPreset\(/, '插件侧要校验 preset id');
  assert.match(mod, /agentPreset \? \{ agentPreset \} : \{\}/, '有 preset 才交给宿主 create');
  assert.match(bridge, /field\(params, "agentPreset"\)/, 'JNI 桥要收 agentPreset');
  assert.match(bridge, /new_session_inner\([^)]*agent_preset/s, '桥要把 preset 传给 Rust');
  assert.match(rust, /payload\["agentPreset"\] = serde_json::Value::String\(preset\.trim\(\)\.to_string\(\)\)/, 'POST 体要带 agentPreset');
  const drawer = read('app/src-tauri/android/native/DrawerView.kt');
  assert.match(drawer, /shell\.newSession\(serverId, workspaceId, mode\.id\)/, '抽屉加号要把选中的模式 id 交给壳');
  assert.match(drawer, /openNewSessionSheet\(server\.id, ws\.id, plus\)/, '加号先弹模式浮窗再建会话');
});
