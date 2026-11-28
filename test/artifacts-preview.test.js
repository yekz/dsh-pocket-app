'use strict';
/**
 * 产物预览判定与取数端点的行为用例。
 *
 * 预览渲染已搬到原生 CodeViewerView：JS 侧只保留「文件能不能预览」的判定，
 * 以及把字节交给原生查看器的下载端点。旧预览端点的鉴权 / 白名单 / 不记 token
 * 约束随下载端点保留下来；HTML 生成与 WebView 预览模块已删除。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const mod = await import(new URL('../lib/artifacts.mjs', import.meta.url).href);
const contracts = await import(new URL('../lib/generated/contracts.mjs', import.meta.url).href);

const tmp = mkdtempSync(path.join(tmpdir(), 'nativepreview-'));
const mdFile = path.join(tmp, 'notes.md');
writeFileSync(mdFile, '# 你好预览\n正文内容');
const jsFile = path.join(tmp, 'app.js');
writeFileSync(jsFile, 'export const a = 1;');
const binFile = path.join(tmp, 'data.bin');
writeFileSync(binFile, 'binary-placeholder');

function fakeRes() {
  return {
    code: null, headers: null, body: null,
    writeHead(code, headers) { this.code = code; this.headers = headers; },
    end(body) { this.body = body; },
  };
}
function makeHandler(extra = {}) {
  return mod.createFileDownloadHandler({
    isAllowed: (abs) => abs.startsWith(tmp),
    ...extra,
  });
}
const urlFor = (p, name) =>
  `${mod.FILE_DOWNLOAD_PATH}?path=${encodeURIComponent(p)}&name=${encodeURIComponent(name)}`;

test('预览判定只认扩展名：md 与代码可预览，二进制与无扩展名不可', () => {
  assert.equal(mod.isPreviewable('notes.md'), true);
  assert.equal(mod.isPreviewable('app.js'), true);
  assert.equal(mod.isPreviewable('style.css'), true);
  assert.equal(mod.isPreviewable(contracts.PREVIEW_EXTENSIONS.length + '.rare'), false);
  assert.equal(mod.isPreviewable('data.bin'), false);
  assert.equal(mod.isPreviewable('noext'), false);
});

test('无点但语义为文本的文件名按大写名放行，其余无点名不放行', () => {
  assert.equal(mod.isPreviewable('Dockerfile'), true);
  assert.equal(mod.isPreviewable('path/to/Makefile'), true);
  assert.equal(mod.isPreviewable('GITIGNORE'), true);
  assert.equal(mod.isPreviewable('.gitignore'), false);
  assert.equal(mod.isPreviewable('LICENSE'), false);
});

test('扩展名大小写不敏感，带目录路径只看最后一段', () => {
  assert.equal(mod.isPreviewable('NOTES.MD'), true);
  assert.equal(mod.isPreviewable('/tmp/data.bin/notes.md'), true);
  assert.equal(mod.isPreviewable('/tmp/notes.md/data.bin'), false);
  assert.equal(mod.isPreviewable(123), false);
});

test('预览端点与 WebView 预览模块已删除，不再有第二条取数面', () => {
  assert.equal(mod.ARTIFACT_PREVIEW_PATH, undefined, '不能再导出预览端点常量');
  for (const rel of [
    '../lib/artifact-preview.mjs',
    '../lib/artifact-preview-entry.js',
    '../lib/artifact-preview-vendor.js',
    '../tools/build-artifact-preview.mjs',
  ]) {
    assert.equal(existsSync(new URL(rel, import.meta.url)), false, `${rel} 必须删除`);
  }
});

test('下载端点是原生查看器唯一取数面，常量值钉死', () => {
  assert.equal(mod.FILE_DOWNLOAD_PATH, '/__dsh-pocket/file');
  assert.notEqual(mod.FILE_DOWNLOAD_PATH, mod.ARTIFACTS_PATH);
});

test('取数端点：checkAuth 拒绝返回 401，不泄露内容', async () => {
  const res = fakeRes();
  await makeHandler({ checkAuth: () => false })(
    { method: 'GET', url: urlFor(mdFile, 'notes.md'), headers: {} }, res);
  assert.equal(res.code, 401);
  assert.ok(!String(res.body).includes('你好预览'));
});

test('取数端点：白名单外路径被拒，不返回内容', async () => {
  const res = fakeRes();
  await makeHandler({ isAllowed: () => false })(
    { method: 'GET', url: urlFor('/etc/passwd', 'passwd'), headers: {} }, res);
  assert.ok(res.code === 400 || res.code === 403);
  assert.ok(!String(res.body).includes('root'));
});

test('取数端点审计日志不记 token 原文', async () => {
  const lines = [];
  const log = { info: (s) => lines.push(s), warn: () => {} };
  const res = fakeRes();
  await makeHandler({ log })(
    { method: 'GET', url: urlFor(mdFile, 'notes.md') + '&token=SUPERSECRETPIN', headers: {} }, res);
  assert.ok(!lines.join('\n').includes('SUPERSECRETPIN'), '日志不得含 token 原文');
});

test('非 GET 返回 405，不给原生查看器误当文件读', async () => {
  const res = fakeRes();
  await makeHandler()({ method: 'POST', url: urlFor(mdFile, 'notes.md'), headers: {} }, res);
  assert.equal(res.code, 405);
  assert.match(String(res.body), /method-not-allowed/);
});

test('成功取数返回字节与 octet-stream，仍带 no-store', async () => {
  const res = fakeRes();
  await makeHandler()({ method: 'GET', url: urlFor(jsFile, 'app.js'), headers: {} }, res);
  assert.equal(res.code, 200);
  assert.equal(res.headers['content-type'], 'application/octet-stream');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.match(res.headers['content-disposition'], /attachment/);
  assert.equal(String(res.body), 'export const a = 1;');
});

test('不可预览的文件仍由下载端点取字节，预览判定只管 UI 分流', async () => {
  assert.equal(mod.isPreviewable(binFile), false);
  const res = fakeRes();
  await makeHandler()({ method: 'GET', url: urlFor(binFile, 'data.bin'), headers: {} }, res);
  assert.equal(res.code, 200);
  assert.equal(String(res.body), 'binary-placeholder');
});
