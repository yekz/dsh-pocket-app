'use strict';
/**
 * 预览页「预览 / diff」双模式的生成用例。buildPreviewHtml 产出的 HTML 必须
 * 带切换按钮、diff 坐标、hunks 渲染，且仍走 DOMPurify 净化与右滑返回。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

const preview = await import(new URL('../lib/artifact-preview.mjs', import.meta.url).href);

test('buildPreviewHtml 接受 diffUrl：渲染预览/diff 切换按钮', () => {
  const html = preview.buildPreviewHtml({
    vendorJs: 'window.__VENDOR__=1;',
    name: 'app.js',
    content: 'const a=1;',
    diffUrl: '/__dsh-pocket/changes-diff?sessionId=s1&seq=9&index=2',
  });
  assert.match(html, />预览</, '必须有预览按钮');
  assert.match(html, />diff</, '必须有 diff 按钮');
  assert.match(html, /pv-mode/, '必须有模式切换控件容器');
});

test('有 diff 时默认进入 diff，预览仍保留为可切换标签', () => {
  const html = preview.buildPreviewHtml({
    name: 'app.js', content: 'const a=1;',
    diffUrl: '/__dsh-pocket/changes-diff?sessionId=s1&seq=9&index=2',
  });
  assert.match(html, /id="pv-tab-diff" class="pv-tab on"/, 'diff 按钮初始为选中态');
  assert.match(html, /id="pv-tab-file" class="pv-tab"/, '预览按钮初始不选');
  assert.match(html, /if \(HAS_DIFF\) \{ setMode\("diff"\); \}/, '打开页面直接渲染 diff');
});

test('buildPreviewHtml 把 diffUrl 安全嵌入脚本，不做可执行拼接', () => {
  const diffUrl = '/__dsh-pocket/changes-diff?sessionId=s1&seq=9&index=2';
  const html = preview.buildPreviewHtml({ name: 'app.js', content: 'x', diffUrl });
  assert.ok(html.includes('changes-diff'), '脚本知道 diff 代理端点');
  assert.match(html, /hunks/, 'diff 模式必须渲染 hunks');
  assert.match(html, /DOMPurify/, 'diff 渲染也要经过净化');
});

test('buildPreviewHtml 无 diffUrl 时不渲染切换（交付文件只有预览）', () => {
  const html = preview.buildPreviewHtml({ name: 'notes.md', content: '# hi' });
  assert.ok(!html.includes('class="pv-mode"'), '无 diff 坐标就不显示切换按钮 DOM');
});

test('预览端点：URL 带齐 sessionId/seq/index 时下发的 HTML 含 diff 切换', async () => {
  const mod = await import(new URL('../lib/artifacts.mjs', import.meta.url).href);
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const nodePath = await import('node:path');
  const tmp = mkdtempSync(nodePath.join(tmpdir(), 'previewdiff-'));
  const f = nodePath.join(tmp, 'app.js');
  writeFileSync(f, 'const a=1;');
  const res = { code: null, headers: null, body: null,
    writeHead(c, h) { this.code = c; this.headers = h; }, end(b) { this.body = b; } };
  const q = 'path=' + encodeURIComponent(f) + '&name=app.js'
    + '&sessionId=s1&seq=9&index=2';
  await mod.createFileDownloadHandler({
    isAllowed: (abs) => abs.startsWith(tmp), vendorJs: '',
  })({ method: 'GET', url: mod.ARTIFACT_PREVIEW_PATH + '?' + q, headers: {} }, res);
  assert.equal(res.code, 200);
  assert.match(String(res.body), />diff</, '带齐坐标就显示 diff 按钮');
  assert.match(String(res.body), /changes-diff/, 'HTML 内含 diff 代理端点');
});

test('buildPreviewHtml 对 diffUrl 做 < > & 转义，防脚本闭合注入', () => {
  const evil = '/x?</script><script>alert(1)//';
  const html = preview.buildPreviewHtml({ name: 'app.js', content: 'x', diffUrl: evil });
  assert.ok(!html.includes('</script><script>alert(1)'), '原始闭合标签不得出现');
  assert.ok(html.includes('\\u003c/script\\u003e'), '危险字符被转成 unicode 转义');
});
