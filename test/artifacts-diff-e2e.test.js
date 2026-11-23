'use strict';
/**
 * L33-B：产物 diff 双模式的端到端（接口层）。
 * 从 changes.summary 构造 changed 产物 → 预览端点带 diff 坐标出 HTML →
 * diff 代理端点按同一组坐标取回 hunks。真机手势不在此层，这里钉住数据链。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const arts = await import(new URL('../lib/artifacts.mjs', import.meta.url).href);
const diffMod = await import(new URL('../lib/artifacts-diff.mjs', import.meta.url).href);

function res() {
  return { code: null, headers: null, body: null,
    writeHead(c, h) { this.code = c; this.headers = h; }, end(b) { this.body = b; } };
}

test('changed 产物 → 预览带看 diff → diff 端点按同坐标返回 hunks（全链）', async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'diff-e2e-'));
  const file = path.join(tmp, 'app.js');
  writeFileSync(file, 'const a=1;\n');
  const SESSION = 'session-e2e';
  const SEQ = 9;

  // ① changes.summary（path 相对 cwd）解析成 changed 产物，带 sessionId/index 坐标。
  const changed = arts.parseChangesSummary(
    { cwd: tmp, files: [{ path: 'app.js', display: 'app.js', added: 1, deleted: 0 }] },
    { seq: SEQ, turn: 3, sessionId: SESSION },
  );
  assert.equal(changed.length, 1);
  const item = changed[0];
  assert.equal(item.path, file, '相对 cwd 解析成绝对路径');
  assert.equal(item.source, 'changed');
  assert.equal(item.index, 0, 'diff 坐标 = files 下标');
  assert.equal(item.sessionId, SESSION);

  // ② 预览端点带齐坐标，HTML 里出现「看 diff」切换与 diff 代理 URL。
  const previewRes = res();
  const q = 'path=' + encodeURIComponent(file) + '&name=app.js'
    + '&sessionId=' + SESSION + '&seq=' + SEQ + '&index=' + item.index;
  await arts.createFileDownloadHandler({ isAllowed: (abs) => abs.startsWith(tmp), vendorJs: '' })(
    { method: 'GET', url: arts.ARTIFACT_PREVIEW_PATH + '?' + q, headers: {} }, previewRes);
  assert.equal(previewRes.code, 200);
  const html = String(previewRes.body);
  assert.match(html, /看 diff/, '带坐标的 changed 产物显示看 diff 按钮');
  assert.match(html, /changes-diff/, 'HTML 指向 diff 代理端点');
  assert.match(html, /sessionId=session-e2e/, '坐标里的 sessionId 进了 diff URL');
  assert.match(html, /seq=9/, 'seq 进了 diff URL');
  assert.match(html, /index=0/, 'index 进了 diff URL');

  // ③ diff 代理端点按同一组坐标返回 hunks：Kotlin 拼的坐标能被消费。
  const calls = [];
  const HUNKS = [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-old', '+const a=1;'] }];
  const handler = diffMod.createChangesDiffEndpoint({
    diff: (sid, seq, index) => { calls.push([sid, seq, index]); return { kind: 'text', path: file, hunks: HUNKS }; },
    isAllowed: (abs) => abs.startsWith(path.resolve(tmp) + path.sep),
  });
  const diffRes = res();
  const dq = 'sessionId=' + SESSION + '&seq=' + SEQ + '&index=' + item.index;
  await handler({ method: 'GET', url: diffMod.CHANGES_DIFF_PATH + '?' + dq, headers: {} }, diffRes);
  assert.equal(diffRes.code, 200);
  assert.deepEqual(calls, [[SESSION, SEQ, 0]], '预览与 diff 端点用同一组坐标');
  assert.deepEqual(JSON.parse(diffRes.body).hunks, HUNKS, 'hunks 红绿数据到达预览页');
});
