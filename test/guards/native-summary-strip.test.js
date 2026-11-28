// 原生总结条端点接线守卫：常量唯一、三处注册、短路顺序、Kotlin 路径同值。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (p) => {
  try { return readFileSync(new URL(p, root), 'utf8'); } catch { return ''; }
};
const proxy = read('lib/proxy.mjs');
const service = read('lib/service.mjs');
const index = read('lib/index.js');
const endpoint = read('lib/native/summary-strip.mjs');
const client = read('app/src-tauri/android/native/NativeStreamClient.kt');
const PATH = '/__dsh-pocket/native/summary-strip';

test('端点常量唯一权威是 /__dsh-pocket/native/summary-strip', async () => {
  let mod = null;
  try { mod = await import('../../lib/native/summary-strip.mjs'); } catch { /* 先红 */ }
  assert.ok(mod, 'lib/native/summary-strip.mjs 必须存在并可导入');
  assert.equal(mod.NATIVE_SUMMARY_STRIP_PATH, PATH);
  assert.match(endpoint, /export const NATIVE_SUMMARY_STRIP_PATH\s*=\s*['"]\/__dsh-pocket\/native\/summary-strip['"]/);
});

test('取数层复用 hostLiveSource 与右侧栏同源的 projectSource', () => {
  assert.match(endpoint, /import\s*\{[^}]*\bhostLiveSource\b[^}]*\}\s*from\s*['"]\.\.\/live\.mjs['"]/);
  assert.match(endpoint, /loadProject\(sessionId\)/);
  assert.doesNotMatch(endpoint, /node:child_process/);
  assert.match(endpoint, /export function createNativeSummaryStrip/);
  assert.match(index, /loadProject:\s*\(sessionId\)\s*=>\s*projectSource\.loadProject\(sessionId\)/);
});

test('proxy 注册常量、参数与 GET 本地短路分支', () => {
  assert.match(proxy, /import\s*\{[^}]*NATIVE_SUMMARY_STRIP_PATH[^}]*\}\s*from\s*['"]\.\/native\/summary-strip\.mjs['"]/);
  assert.ok(/nativeSummaryStrip\s*=\s*null/.test(proxy), 'createPocketProxy 参数表要有 nativeSummaryStrip = null');
  assert.ok(/nativeSummaryStrip\s*&&\s*pathnameOf\(req\.url\)\s*===\s*NATIVE_SUMMARY_STRIP_PATH/.test(proxy), '要按常量短路该路径');
  assert.match(proxy, /nativeSummaryStrip\.handleRequest\(req,\s*res\)/);
  const shortAt = proxy.indexOf('nativeSummaryStrip.handleRequest(req, res)');
  const token302At = proxy.indexOf('res.writeHead(302, { location: clean');
  assert.ok(shortAt > 0 && token302At > 0 && shortAt < token302At, '短路必须在 ?token=→302 之前');
});

test('service 与 index 把端点接进代理', () => {
  assert.ok(/nativeSummaryStrip\s*=\s*null/.test(service), 'service 参数表要有 nativeSummaryStrip = null');
  assert.match(service, /\.\.\.\(nativeSummaryStrip\s*\?\s*\{ nativeSummaryStrip \}\s*:\s*\{\}\)/);
  assert.match(index, /createNativeSummaryStrip\(\{[\s\S]{0,200}?loadProject:[\s\S]{0,120}?projectSource\.loadProject/);
  assert.match(index, /nativeSummaryStrip,\s*\n\s*\/\/ 原生排队消息坞端点/);
});

test('Kotlin 客户端路径与后端常量逐字一致', () => {
  assert.match(client, new RegExp('const val NATIVE_SUMMARY_STRIP_PATH = "' + PATH + '"'));
  assert.match(client, /fetchSummaryStrip\(sessionId: String, callback: \(SummaryStrip\?\) -> Unit\)/);
  assert.match(client, /SummaryStripParser\.parse\(/);
});
