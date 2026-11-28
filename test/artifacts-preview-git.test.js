// 右栏 Git 文件预览：URL 带 gitScope 时，预览 HTML 的 diffUrl 指向 git-diff 端点。
import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

const mod = await import(new URL('../lib/artifacts.mjs', import.meta.url).href);

function runPreview(query) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'previewgit-'));
  const file = path.join(tmp, 'a.js');
  writeFileSync(file, 'const a=1;');
  const res = {
    code: null, body: null,
    writeHead(code) { this.code = code; }, end(body) { this.body = body; },
  };
  const url = mod.ARTIFACT_PREVIEW_PATH + '?path=' + encodeURIComponent(file)
    + '&name=a.js&' + query;
  return mod.createFileDownloadHandler({ isAllowed: (abs) => abs.startsWith(tmp), vendorJs: '' })(
    { method: 'GET', url, headers: {} }, res,
  ).then(() => ({ res, file }));
}

test('预览 URL 带 gitScope=staged 时，HTML 指向 git-diff 端点且默认进 diff', async () => {
  const { res } = await runPreview('gitScope=staged');
  assert.equal(res.code, 200);
  assert.match(String(res.body), /git-diff/, 'diffUrl 指向 Git 端点');
  assert.match(String(res.body), /scope=staged/, 'scope 原样透传');
  assert.match(String(res.body), /id="pv-tab-diff" class="pv-tab on"/, '默认进 diff');
});

test('预览 URL 带 gitScope=unstaged 时，scope 透传', async () => {
  const { res } = await runPreview('gitScope=unstaged');
  assert.equal(res.code, 200);
  assert.match(String(res.body), /scope=unstaged/);
});

test('预览 URL 没有 gitScope 时不生成 git diffUrl', async () => {
  const { res } = await runPreview('');
  assert.equal(res.code, 200);
  assert.ok(!String(res.body).includes('git-diff'), '没带 scope 就走原来的产物预览口径');
});
