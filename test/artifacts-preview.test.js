'use strict';
/**
 * 产物预览端点的行为用例：与 file-download.test.js 同款 fake req/res，
 * 不启真实网络。预览端点必须沿用下载端点的鉴权 / 白名单 / 上限 / 不记 token，
 * 只是把响应从 attachment 换成一个自带渲染库的自包含 HTML。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const mod = await import(new URL('../lib/artifacts.mjs', import.meta.url).href);
const preview = await import(new URL('../lib/artifact-preview.mjs', import.meta.url).href);

const tmp = mkdtempSync(path.join(tmpdir(), 'previewtest-'));
const mdFile = path.join(tmp, 'notes.md');
writeFileSync(mdFile, '# 你好预览' + '\n' + '正文内容');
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
    vendorJs: 'window.__VENDOR_MARK__=1;',
    ...extra,
  });
}
const urlFor = (p, name) =>
  `${mod.ARTIFACT_PREVIEW_PATH}?path=${encodeURIComponent(p)}&name=${encodeURIComponent(name)}`;

test('预览端点常量只定义一次，且不等于下载端点', () => {
  assert.equal(mod.ARTIFACT_PREVIEW_PATH, '/__dsh-pocket/preview');
  assert.notEqual(mod.ARTIFACT_PREVIEW_PATH, mod.FILE_DOWNLOAD_PATH);
});

test('扩展名判定：md 与代码文件可预览，二进制不可', () => {
  assert.equal(preview.isPreviewable('notes.md'), true);
  assert.equal(preview.isPreviewable('app.js'), true);
  assert.equal(preview.isPreviewable('style.css'), true);
  assert.equal(preview.isPreviewable('data.bin'), false);
  assert.equal(preview.isPreviewable('noext'), false);
});

test('预览端点返回自包含 HTML：含三库、内容，不下载，no-store', async () => {
  const res = fakeRes();
  await makeHandler()({ method: 'GET', url: urlFor(mdFile, 'notes.md'), headers: {} }, res);
  assert.equal(res.code, 200);
  assert.match(res.headers['content-type'], /text\/html/);
  assert.equal(res.headers['content-disposition'], undefined, '预览不能带 attachment');
  assert.equal(res.headers['cache-control'], 'no-store');
  const body = String(res.body);
  assert.match(body, /__VENDOR_MARK__/, 'HTML 必须内联渲染库');
  assert.match(body, /DOMPurify/, '渲染脚本必须经过 DOMPurify 净化');
  assert.match(body, /markdownit/, '渲染脚本必须用 markdown-it');
  assert.ok(body.includes('你好预览'), 'HTML 内嵌文件内容');
});

test('预览端点：checkAuth 拒绝返回 401，不泄露内容', async () => {
  const res = fakeRes();
  await makeHandler({ checkAuth: () => false })(
    { method: 'GET', url: urlFor(mdFile, 'notes.md'), headers: {} }, res);
  assert.equal(res.code, 401);
  assert.ok(!String(res.body).includes('你好预览'));
});

test('预览端点：白名单外路径被拒，不返回内容', async () => {
  const res = fakeRes();
  await makeHandler({ isAllowed: () => false })(
    { method: 'GET', url: urlFor('/etc/passwd', 'passwd'), headers: {} }, res);
  assert.ok(res.code === 400 || res.code === 403);
  assert.ok(!String(res.body).includes('root'));
});

test('预览端点：审计日志不记 token 原文', async () => {
  const lines = [];
  const log = { info: (s) => lines.push(s), warn: () => {} };
  const res = fakeRes();
  await makeHandler({ log })(
    { method: 'GET', url: urlFor(mdFile, 'notes.md') + '&token=SUPERSECRETPIN', headers: {} }, res);
  assert.ok(!lines.join('\n').includes('SUPERSECRETPIN'), '日志不得含 token 原文');
});

test('预览页内联 highlight.js token 着色规则（代码高亮）', () => {
  const html = preview.buildPreviewHtml({ vendorJs: '', name: 'a.js', content: 'const x = 1;' });
  // hljs 库生成 hljs-keyword / hljs-string / hljs-comment 类名，必须有对应颜色规则才看得到高亮。
  assert.match(html, /\.hljs-keyword[^}]*color:/, '关键字要有颜色，否则代码块全黑');
  assert.match(html, /\.hljs-string[^}]*color:/, '字符串要有颜色');
  assert.match(html, /\.hljs-comment[^}]*color:/, '注释要有颜色');
});

test('预览页无返回按钮、无左右/底部 padding（保留顶部避让顶栏）', () => {
  const html = preview.buildPreviewHtml({ vendorJs: '', name: 'a.md', content: 'x' });
  assert.ok(!html.includes('id="pv-close"'), '不要渲染「返回」按钮，靠右滑与系统返回键');
  const bodyRule = html.match(/\.pv-body\{padding:calc[^}]*\}/)?.[0] ?? '';
  assert.ok(bodyRule.includes('var(--pv-safe-top)'), '顶部要保留 safe-top 避让手机顶栏');
  assert.ok(!/14px|24px/.test(bodyRule), '左右与底部 padding 要为 0，不能有 14px/24px 留白');
});

test('非 GET 返回 405', async () => {
  const res = fakeRes();
  await makeHandler()({ method: 'POST', url: urlFor(mdFile, 'notes.md'), headers: {} }, res);
  assert.equal(res.code, 405);
});
