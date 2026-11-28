'use strict';
/**
 * diff 交付给原生查看器的行为用例。
 *
 * 旧预览页在 HTML 里拼 diffUrl / 切换按钮；现在两个 diff 端点回包同时带
 * hunks 与 unified text，Kotlin 取回纯文本交给 DiffRender 渲染。这里钉住
 * 坐标校验、双份载荷、原生只看文本字段这三条，不再断言 HTML。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { nativeSource, readNative } from './helpers/native-source.js';

const changes = await import(new URL('../lib/artifacts-diff.mjs', import.meta.url).href);
const git = await import(new URL('../lib/git-diff.mjs', import.meta.url).href);
const { hunksToUnifiedText } = await import(new URL('../lib/native/diff.mjs', import.meta.url).href);

const tmp = mkdtempSync(path.join(tmpdir(), 'nativediff-'));
const file = path.join(tmp, 'app.js');
writeFileSync(file, 'const a=1;\n');
const HUNKS = [{
  oldStart: 1, oldLines: 1, newStart: 1, newLines: 1,
  lines: ['-const a=0;', '+const a=1;'],
}];

function res() {
  return {
    code: null, headers: null, body: null,
    writeHead(c, h) { this.code = c; this.headers = h; }, end(b) { this.body = b; },
  };
}
const isAllowed = (abs) => abs.startsWith(path.resolve(tmp) + path.sep);

test('改动 diff 回包同时带 hunks 与 unified text，原生渲染器可直接消费', async () => {
  const calls = [];
  const handler = changes.createChangesDiffEndpoint({
    diff: (sid, seq, index) => { calls.push([sid, seq, index]); return { kind: 'text', path: file, hunks: HUNKS }; },
    isAllowed,
  });
  const out = res();
  await handler({ method: 'GET', url: changes.CHANGES_DIFF_PATH + '?sessionId=s1&seq=9&index=2', headers: {} }, out);
  assert.equal(out.code, 200);
  assert.deepEqual(calls, [['s1', 9, 2]], '坐标原样传给宿主取数');
  const body = JSON.parse(out.body);
  assert.deepEqual(body.hunks, HUNKS, 'structured 载荷仍在，供其它消费者使用');
  assert.equal(body.text, hunksToUnifiedText(HUNKS), 'unified text 由同一份 hunks 生成');
  assert.match(body.text, /@@ -1 \+1 @@/);
  assert.match(body.text, /\+const a=1;/);
});

test('坐标缺失或非法返回 400，不调宿主取数', async () => {
  let calls = 0;
  const handler = changes.createChangesDiffEndpoint({
    diff: () => { calls += 1; return { kind: 'text', path: file, hunks: HUNKS }; },
    isAllowed,
  });
  for (const q of ['sessionId=s1&seq=x&index=2', 'sessionId=&seq=9&index=2', 'sessionId=s1&seq=9&index=-1']) {
    const out = res();
    await handler({ method: 'GET', url: changes.CHANGES_DIFF_PATH + '?' + q, headers: {} }, out);
    assert.equal(out.code, 400, `${q} 应被判非法坐标`);
  }
  assert.equal(calls, 0, '坐标不完整时不能向宿主发 diff 请求');
});

test('改动 diff 端点鉴权 401、越界路径 403，不把 diff 文本带出去', async () => {
  const ok = res();
  await changes.createChangesDiffEndpoint({ diff: () => ({ kind: 'text', path: file, hunks: HUNKS }), isAllowed, checkAuth: () => false })(
    { method: 'GET', url: changes.CHANGES_DIFF_PATH + '?sessionId=s1&seq=9&index=2', headers: {} }, ok);
  assert.equal(ok.code, 401);
  assert.ok(!String(ok.body).includes('const a=1'));

  const bad = res();
  await changes.createChangesDiffEndpoint({ diff: () => ({ kind: 'text', path: '/etc/passwd', hunks: HUNKS }), isAllowed })(
    { method: 'GET', url: changes.CHANGES_DIFF_PATH + '?sessionId=s1&seq=9&index=2', headers: {} }, bad);
  assert.equal(bad.code, 403);
  assert.ok(!String(bad.body).includes('root'), '回包里的路径也要过白名单');
});

test('Git diff 回包同样带 hunks 与 text，scope 原样送到取数函数', async () => {
  const calls = [];
  const handler = git.createGitDiffEndpoint({
    diff: (abs, scope) => { calls.push([abs, scope]); return { kind: 'text', path: abs, hunks: HUNKS, text: 'legacy' }; },
    isAllowed,
  });
  const out = res();
  await handler({ method: 'GET', url: git.GIT_DIFF_PATH + '?path=' + encodeURIComponent(file) + '&scope=staged', headers: {} }, out);
  assert.equal(out.code, 200);
  assert.deepEqual(calls, [[file, 'staged']]);
  const body = JSON.parse(out.body);
  assert.deepEqual(body.hunks, HUNKS);
  assert.equal(body.text, 'legacy', '取数自带的 unified text 不被覆盖');
});

test('Git diff 只接受 staged / unstaged，越界 scope 不给 diff', async () => {
  let calls = 0;
  const handler = git.createGitDiffEndpoint({
    diff: () => { calls += 1; return { kind: 'text', path: file, hunks: HUNKS }; },
    isAllowed,
  });
  const out = res();
  await handler({ method: 'GET', url: git.GIT_DIFF_PATH + '?path=' + encodeURIComponent(file) + '&scope=bogus', headers: {} }, out);
  assert.equal(out.code, 400);
  assert.equal(calls, 0);
});

test('hunksToUnifiedText 对空/坏输入退化为空串，不拼出可执行 HTML', () => {
  assert.equal(hunksToUnifiedText([]), '');
  assert.equal(hunksToUnifiedText(null), '');
  assert.equal(hunksToUnifiedText([{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['</script><script>alert(1)//'] }]),
    '@@ -1 +1 @@\n</script><script>alert(1)//');
  const diffText = hunksToUnifiedText(HUNKS);
  assert.ok(!diffText.includes('<script>'), '数据载荷是 diff 文本，不是可执行脚本');
});

test('原生只认 diff 文本字段：取回后交给 DiffRender，不再拼 diffUrl', () => {
  const shell = readNative('NativeShell.kt');
  const viewer = readNative('CodeViewerView.kt');
  assert.match(shell, /optString\("diff", ""\)/, 'bridge 回包的 diff 字段是原生唯一载荷');
  assert.match(shell, /showCodeViewer\(name, path, diff\)/, 'diff 文本传到查看器');
  assert.match(viewer, /DiffRender\.render\(palette, diffText\)/, 'diff 作为纯文本渲染');
  assert.doesNotMatch(nativeSource(), /diffUrl|buildPreviewHtml|showArtifactPreview/, '不再有 HTML 预览接线');
  assert.doesNotMatch(nativeSource(), /ARTIFACT_PREVIEW_PATH|CHANGES_DIFF_PATH/, '端点常量只在 Rust 侧持有');
});
