// 会话总结卡片取数层接线守卫：端点常量、三处注册、短路顺序、纯函数复用、AG-UI usage 透传。
// 原生 / 网页画卡行为分别由各自的守卫与真机验证；这里钉住 Node 侧的契约与顺序。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (p) => {
  try { return readFileSync(new URL(p, root), 'utf8'); } catch { return ''; }
};
/** 先读源码再做静态断言：模块未建时给空串，让断言说清缺什么，而不是在文件顶部抛。 */
const proxy = read('lib/proxy.mjs');
const service = read('lib/service.mjs');
const index = read('lib/index.js');
const agui = read('lib/agui.mjs');
const endpoint = read('lib/native/round-summary.mjs');

const PATH = '/__dsh-pocket/native/round-summary';

test('端点常量值是唯一权威 /__dsh-pocket/native/round-summary', async () => {
  let mod = null;
  try { mod = await import('../../lib/native/round-summary.mjs'); } catch { /* 先红 */ }
  assert.ok(mod, 'lib/native/round-summary.mjs 必须存在并可导入');
  assert.equal(mod.NATIVE_ROUND_SUMMARY_PATH, PATH);
  assert.match(endpoint, /export const NATIVE_ROUND_SUMMARY_PATH\s*=\s*['"]\/__dsh-pocket\/native\/round-summary['"]/);
});

test('取数层复用 deriveTurns 与 summarizeRound，产物 size 用 fs stat 现取', () => {
  assert.ok(endpoint, 'lib/native/round-summary.mjs 必须存在');
  assert.match(endpoint, /import\s*\{[^}]*\bderiveTurns\b[^}]*\}\s*from\s*['"]\.\/history\.mjs['"]/);
  assert.match(endpoint, /import\s*\{[^}]*\bsummarizeRound\b[^}]*\}\s*from\s*['"]\.\.\/round-summary\.mjs['"]/);
  assert.match(endpoint, /from\s*['"]node:fs\/promises['"]/);
  assert.match(endpoint, /export function createNativeRoundSummary/);
  // 上游失败必须回 ok:false，不伪装成空会话。
  assert.match(endpoint, /ok:\s*false/);
});

test('proxy.mjs 注册常量、参数与 GET/POST 本地短路分支', () => {
  assert.match(proxy, /import\s*\{[^}]*NATIVE_ROUND_SUMMARY_PATH[^}]*\}\s*from\s*['"]\.\/native\/round-summary\.mjs['"]/);
  assert.ok(/nativeRoundSummary\s*=\s*null/.test(proxy), 'createPocketProxy 参数表要有 nativeRoundSummary = null');
  assert.ok(/nativeRoundSummary\s*&&\s*pathnameOf\(req\.url\)\s*===\s*NATIVE_ROUND_SUMMARY_PATH/.test(proxy), '要按常量短路该路径');
  assert.match(proxy, /nativeRoundSummary\.handleRequest\(req,\s*res\)/);
  // 网页经 Tauri pocket_fetch_stream 只 POST；GET 是 Kotlin / 直连契约，两者都要接。
  assert.match(proxy, /NATIVE_ROUND_SUMMARY_PATH[\s\S]{0,240}?req\.method\s*===\s*'GET'[\s\S]{0,120}?req\.method\s*===\s*'POST'|NATIVE_ROUND_SUMMARY_PATH[\s\S]{0,240}?\[\s*'GET'\s*,\s*'POST'\s*\]/);
});

test('round-summary 短路在 ?token=→302 之前，且紧邻 nativeStats 分支', () => {
  const shortAt = proxy.indexOf('nativeRoundSummary.handleRequest(req, res)');
  const statsAt = proxy.indexOf('nativeStats.handleRequest(req, res)');
  const token302At = proxy.indexOf('res.writeHead(302, { location: clean');
  assert.ok(shortAt > 0, 'round-summary 短路分支必须存在');
  assert.ok(statsAt > 0, 'nativeStats 短路分支必须存在');
  assert.ok(token302At > 0, '?token=→302 分支必须存在');
  assert.ok(shortAt < token302At, 'round-summary 短路必须在 ?token=→302 之前，带 PIN 的 GET/POST 不能被跳走');
  assert.ok(shortAt > statsAt && shortAt - statsAt < 800, 'round-summary 短路应紧邻 nativeStats 分支');
});

test('service.mjs 参数表加 nativeRoundSummary 并转发给 proxy', () => {
  assert.ok(/nativeRoundSummary\s*=\s*null/.test(service), 'createPocketService 参数表要有 nativeRoundSummary = null');
  const start = service.indexOf('proxy = await createProxy({');
  const end = service.indexOf('if (p !== port)', start);
  assert.ok(start > 0 && end > start, '要找到 createProxy 调用体');
  assert.match(service.slice(start, end), /nativeRoundSummary/, '创建代理时必须把 nativeRoundSummary 传下去');
});

test('index.js 导入、实例化并注入 nativeHistory / artifactsHub / ctx / log', () => {
  assert.match(index, /import\s*\{[^}]*createNativeRoundSummary[^}]*\}\s*from\s*['"]\.\/native\/round-summary\.mjs['"]/);
  const from = index.indexOf('const nativeStats =');
  const to = index.indexOf('const aguiCapsHub');
  assert.ok(from > 0 && to > from, '要找到 native 端点实例化区');
  const area = index.slice(from, to);
  assert.match(area, /createNativeRoundSummary/);
  for (const token of ['nativeHistory', 'artifactsHub', 'ctx', 'log: logger']) {
    assert.ok(area.includes(token), `实例化必须注入 ${token}`);
  }
  const svcStart = index.indexOf('const service = internals.service ?? createPocketService({');
  const svcEnd = index.indexOf('auth: {', svcStart);
  assert.ok(svcStart > 0 && svcEnd > svcStart, '要找到 createPocketService 调用体');
  assert.match(index.slice(svcStart, svcEnd), /nativeRoundSummary/, '必须把 nativeRoundSummary 传给 service');
});

test('AG-UI 源码把 usage chunk 透传成 USAGE 事件，带同款 base 归属字段', () => {
  assert.ok(agui, 'lib/agui.mjs 必须存在');
  assert.match(agui, /chunk\.type\s*===\s*['"]usage['"]/);
  assert.match(agui, /type:\s*['"]USAGE['"]/);
  assert.doesNotMatch(agui, /block-start\s*\/\s*usage\s*\/\s*finish\s*不产生事件/, '旧注释必须改成当前态');
});

test('AG-UI mapper 收到 usage 时 emit USAGE，usage 原样带出并带 threadId/runId', async () => {
  const { createAssistantStreamMapper } = await import('../../lib/agui.mjs');
  const mapper = createAssistantStreamMapper({ threadId: 't1', runId: 'r1' });
  const usage = { inputTokens: 120, cacheReadTokens: 30, outputTokens: 7 };
  const events = mapper.push({ type: 'chunk', chunk: { type: 'usage', usage } });
  const emitted = events.find((e) => e.type === 'USAGE');
  assert.ok(emitted, 'usage chunk 必须透传成 USAGE 事件');
  assert.deepEqual(emitted.usage, usage, 'usage 对象必须原样带出');
  assert.equal(emitted.threadId, 't1', 'USAGE 与其它事件共用 base.threadId');
  assert.equal(emitted.runId, 'r1', 'USAGE 与其它事件共用 base.runId');
});
