'use strict';
/**
 * 改动文件 diff 代理端点的行为用例。端点从宿主 workspaceChanges.diff 取真实 diff，
 * 鉴权由 proxy 统一层完成，这里只验参数校验、白名单、响应形态与不记 token。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';

const mod = await import(new URL('../lib/artifacts-diff.mjs', import.meta.url).href);

function fakeRes() {
  return {
    code: null, headers: null, body: null,
    writeHead(code, headers) { this.code = code; this.headers = headers; },
    end(body) { this.body = body; },
  };
}
const DIFF_SAMPLE = {
  kind: 'text', path: '/w/app.js', display: 'app.js', before: true, after: true, coarse: false,
  hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' a', '-b', '+c'] }],
};
function makeHandler(extra = {}) {
  const calls = [];
  const handler = mod.createChangesDiffEndpoint({
    diff: (sessionId, seq, index) => { calls.push([sessionId, seq, index]); return Promise.resolve(DIFF_SAMPLE); },
    // 端点内部先 path.resolve(result.path)：Windows 上 '/w/app.js' 变成 'E:\w\app.js'。
    // 白名单用同一口径判定，避免测试在 Unix 绿、在 Windows 假红 403。
    isAllowed: (abs) => abs.startsWith(path.resolve('/w') + path.sep),
    ...extra,
  });
  return { handler, calls };
}
const url = (q) => mod.CHANGES_DIFF_PATH + '?' + q;

test('diff 代理端点常量只定义一次，独立于预览与下载端点', () => {
  assert.equal(mod.CHANGES_DIFF_PATH, '/__dsh-pocket/changes-diff');
});

test('diff 代理：按 sessionId+seq+index 调用宿主 diff，返回 JSON no-store', async () => {
  const { handler, calls } = makeHandler();
  const res = fakeRes();
  await handler({ method: 'GET', url: url('sessionId=s1&seq=9&index=2&token=SECRET'), headers: {} }, res);
  assert.deepEqual(calls, [['s1', 9, 2]]);
  assert.equal(res.code, 200);
  assert.match(String(res.headers['content-type']), /application\/json/);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(JSON.parse(res.body).hunks.length, 1);
});

test('diff 代理：回包带 unified text，供原生 DiffRender 直接渲染', async () => {
  const { handler } = makeHandler();
  const res = fakeRes();
  await handler({ method: 'GET', url: url('sessionId=s1&seq=9&index=2'), headers: {} }, res);
  const body = JSON.parse(res.body);
  assert.match(body.text, /^@@ -1,2 \+1,2 @@/, 'hunk 头与 hunks 同坐标');
  assert.match(body.text, /\n-b\n\+c/, '改动行带 +/- 前缀');
});

test('diff 代理：坐标缺失或非法返回 400，不调用宿主', async () => {
  const { handler, calls } = makeHandler();
  for (const q of ['seq=9&index=2', 'sessionId=s1&index=2', 'sessionId=s1&seq=x&index=2', 'sessionId=s1&seq=9&index=-1']) {
    const res = fakeRes();
    await handler({ method: 'GET', url: url(q), headers: {} }, res);
    assert.equal(res.code, 400, q);
  }
  assert.equal(calls.length, 0);
});

test('diff 代理：checkAuth 拒绝返回 401，不调用宿主', async () => {
  const { handler, calls } = makeHandler({ checkAuth: () => false });
  const res = fakeRes();
  await handler({ method: 'GET', url: url('sessionId=s1&seq=9&index=0'), headers: {} }, res);
  assert.equal(res.code, 401);
  assert.equal(calls.length, 0);
});

test('diff 代理：宿主无 diff 返回 404', async () => {
  const { handler } = makeHandler({ diff: () => Promise.resolve(null) });
  const res = fakeRes();
  await handler({ method: 'GET', url: url('sessionId=s1&seq=9&index=0'), headers: {} }, res);
  assert.equal(res.code, 404);
});

test('diff 代理：diff.path 在白名单外返回 403，不泄露内容', async () => {
  const { handler } = makeHandler({ diff: () => Promise.resolve({ ...DIFF_SAMPLE, path: '/etc/passwd' }) });
  const res = fakeRes();
  await handler({ method: 'GET', url: url('sessionId=s1&seq=9&index=0'), headers: {} }, res);
  assert.equal(res.code, 403);
  assert.ok(!String(res.body).includes('root'));
});

test('diff 代理：审计日志不记 token 原文', async () => {
  const lines = [];
  const log = { info: (s) => lines.push(s), warn: () => {} };
  const { handler } = makeHandler({ log });
  const res = fakeRes();
  await handler({ method: 'GET', url: url('sessionId=s1&seq=9&index=0&token=SUPERSECRETPIN'), headers: {} }, res);
  assert.ok(!lines.join(' | ').includes('SUPERSECRETPIN'));
});

test('diff 代理：非 GET 返回 405', async () => {
  const { handler } = makeHandler();
  const res = fakeRes();
  await handler({ method: 'POST', url: url('sessionId=s1&seq=9&index=0'), headers: {} }, res);
  assert.equal(res.code, 405);
});
