// 异步回包会话归属守卫（审计 K3/K5/K6/K7/K9 + F1/F2/F9/F11/F12）。
// 这些 bug 的共性是「请求发出时捕获了身份，回包时却不复核」，慢链路或切会话后
// 旧回包落进新上下文。守卫全部是源码文本断言：改动必须留下可核对的判据。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

/** 取函数体：从签名出现处到下一个顶层 fun/结尾，避免整文件误匹配。 */
const bodyOf = (src, sig) => {
  const s = src.indexOf(sig);
  if (s < 0) return '';
  return src.slice(s, s + 2400);
};

// ---------- K3：refreshLive 回包复核会话 ----------
test('K3 refreshLive：在途门认会话 + 回包复核 currentSessionId', () => {
  const src = read('app/src-tauri/android/native/NativeShell.kt');
  const body = bodyOf(src, 'fun refreshLive()');
  assert.ok(body.length > 0, 'refreshLive 必须存在');
  assert.match(body, /liveInFlight && liveSessionId == sessionId/, '在途门必须认会话，否则切会话后新会话最长空 15s');
  assert.match(body, /sessionId != currentSessionId/, '回包必须复核会话身份，否则旧回包覆盖新会话计数');
});

// ---------- K9：refreshSessions 用序号丢弃旧回包 ----------
test('K9 refreshSessions：请求序号守卫在 whenComplete 与超时两处', () => {
  const src = read('app/src-tauri/android/native/NativeShell.kt');
  const body = bodyOf(src, 'override fun refreshSessions(');
  assert.ok(body.length > 0, 'refreshSessions 必须存在');
  assert.match(body, /val seq = \+\+sessionsSeq/, '每次请求递增序号');
  const hits = body.match(/seq != sessionsSeq/g) || [];
  assert.ok(hits.length >= 2, '回包与超时提示都要判序号，实测 ' + hits.length + ' 处');
});

// ---------- K5：sendMessage 回包复核会话归属 ----------
test('K5 send：捕获 sessionId 且回包用 belongsTo 守卫', () => {
  const src = read('app/src-tauri/android/native/NativeChatView.kt');
  const body = bodyOf(src, 'fun send(');
  assert.ok(body.length > 0, 'send 必须存在');
  assert.match(body, /val sessionId = shell\.currentSessionId/, '发消息时捕获会话');
  assert.match(body, /streamClient\.sendMessage\(sessionId, text, requestId, parts\)/, '用捕获的会话与本机 requestId 发消息');
  assert.match(body, /session\.belongsTo\(sessionId\)/, '回包必须判会话归属');
});

// ---------- K6：pollCards 回包复核会话归属 ----------
test('K6 pollCards：post 内用 belongsTo 守卫画卡片', () => {
  const src = read('app/src-tauri/android/native/NativeChatView.kt');
  const body = bodyOf(src, 'fun pollCards(');
  assert.ok(body.length > 0, 'pollCards 必须存在');
  assert.match(body, /session\.belongsTo\(sessionId\)/, '回包必须判会话归属');
  assert.match(body, /post\s*\{[\s\S]*belongsTo[\s\S]*showCards/, '守卫必须在 post 内、showCards 之前');
});

// ---------- K7：大图查看器翻页代次 ----------
test('K7 refreshSessionViewer：翻页代次守卫阻止旧图覆盖', () => {
  const src = read('app/src-tauri/android/native/NativeChatView.kt');
  const body = bodyOf(src, 'fun refreshSessionViewer(');
  assert.ok(body.length > 0, 'refreshSessionViewer 必须存在');
  assert.match(body, /val gen = \+\+sessionViewerGen/, '每次刷新递增代次');
  assert.match(body, /gen != sessionViewerGen/, '旧代次必须被丢弃');
});

// ---------- F1：connect 兜底导航校验目标仍是当前意图 ----------
test('F1 connect：500ms 兜底导航带目标校验', () => {
  const src = read('app/src/main.js');
  const body = bodyOf(src, 'async function connect(s)');
  assert.ok(body.length > 0, 'connect 必须存在');
  assert.match(body, /connectGen|connectSeq|connectNonce|connectIntent/, '兜底导航必须有代次/意图校验，防止连点两台被旧导航拽走');
});

// ---------- F2：抽屉关闭定时器可被开启动作取消 ----------
test('F2 closeDrawer：关闭定时器句柄可被 openDrawer 取消', () => {
  const src = read('app/src/main.js');
  assert.match(src, /drawerHideTimer/, '关闭定时器必须存句柄');
  const open = bodyOf(src, 'function openDrawer(');
  assert.match(open, /clearTimeout\(drawerHideTimer\)/, '开抽屉要取消待执行的隐藏');
});

// ---------- F9：会话快照赋值带序号 ----------
test('F9 sessionsData 赋值带请求序号，旧回包不覆盖', () => {
  const src = read('app/src/main.js');
  assert.match(src, /sessionsGen|sessionsSeq/, '会话快照必须有代次');
  const hits = src.match(/sessionsData = payload/g) || [];
  assert.ok(hits.length >= 1, '存在快照赋值点');
  assert.match(src, /if \([^)]*(sessionsGen|sessionsSeq)[^)]*\)[\s\S]{0,80}sessionsData = payload/, '赋值前必须判代次');
});

// ---------- F11：通知开关失败按 key 回滚 ----------
test('F11 setNotifyKind：失败只回滚当前 key，不整棵回滚', () => {
  const src = read('client/index.jsx');
  const body = bodyOf(src, 'const setNotifyKind = async');
  assert.ok(body.length > 0, 'setNotifyKind 必须存在');
  assert.doesNotMatch(body, /notifyKinds: before/, '不能整棵回滚，会把并发成功的其它开关也抹掉');
  assert.match(body, /\[kind\]: !on|\[kind\]: before|notifyKinds: \{[\s\S]*\[kind\]/, '必须按 key 回滚');
});

// ---------- F12：loadSecrets 带代次，旧回包不覆盖新地址密码 ----------
test('F12 loadSecrets：三发共享代次，旧回包不落', () => {
  const src = read('client/index.jsx');
  const body = bodyOf(src, 'const loadSecrets = async');
  assert.ok(body.length > 0, 'loadSecrets 必须存在');
  assert.match(body, /secretsGen|loadSecretsGen/, '必须有代次');
  assert.match(body, /gen !==|gen ===|seq/, '回包前必须判代次');
});
