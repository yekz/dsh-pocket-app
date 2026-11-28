// 右栏 Git 文件预览：scope 从 Kotlin 行点击经 bridge 传到 git-diff 端点。
// 旧实现把 gitScope 拼进预览 HTML 的 diffUrl；现在由 openArtifact 的 gitScope 参数传递。
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { nativeSource, readNative } from './helpers/native-source.js';

const right = readNative('RightDrawerView.kt');
const actions = readNative('ShellActions.kt');
const shell = readNative('NativeShell.kt');
const gitMod = await import(new URL('../lib/git-diff.mjs', import.meta.url).href);

function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数：' + signature);
  const open = source.indexOf('{', start + signature.length - 1);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error('函数没有闭合：' + signature);
}

const gitRow = bodyOf(right, 'private fun gitRow(');
const HUNKS = [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }];

test('Git 文件行把 staged / unstaged scope 传给 openArtifact，不拼预览 URL', () => {
  assert.match(gitRow, /val scope = if \(staged\) "staged" else "unstaged"/, 'scope 二选一');
  assert.match(gitRow, /shell\.openArtifact\(display, abs, scope, "", "", ""\)/, 'git 文件带 scope 走原生查看器');
  assert.match(right, /gitRow\(f, proj, true\)/, '已暂存组传 true');
  assert.match(right, /gitRow\(f, proj, false\)/, '变更组传 false');
  assert.doesNotMatch(gitRow, /ARTIFACT_PREVIEW_PATH|gitScope=|diffUrl|changes-diff/, '不再把 scope 拼进 URL');
});

test('不可预览的 Git 文件仍走下载端点，不进原生查看器', () => {
  assert.match(gitRow, /if \(preview\) shell\.openArtifact[\s\S]{0,160}else shell\.downloadArtifact\(url, display\)/,
    '分流仍在：可预览进查看器，其余下载');
  assert.match(gitRow, /FILE_DOWNLOAD_PATH/, '下载复用唯一端点常量');
  assert.doesNotMatch(gitRow, /openExternal\(/, '不交给系统浏览器打开网页');
});

test('ShellActions 与 NativeShell 声明并实现带 scope 的取 diff 入口', () => {
  assert.match(actions,
    /fun fetchDiff\(serverId: String, path: String, scope: String, sessionId: String, seq: String, index: String, done:/,
    '接口带独立 scope 参数');
  assert.match(actions,
    /fun openArtifact\(name: String, path: String, gitScope: String, sessionId: String, seq: String, index: String\)/,
    '统一入口带 gitScope');
  assert.match(shell, /override fun fetchDiff\(/, 'NativeShell 实现取 diff');
  assert.match(shell, /override fun openArtifact\(/, 'NativeShell 实现统一入口');
  const fetch = bodyOf(shell, 'override fun fetchDiff(');
  assert.match(fetch, /\.put\("gitPath", path\)\.put\("scope", scope\)/, 'scope 进 bridge 参数');
  assert.match(fetch, /NativeShellBridge\.submit\("shell\.fetchDiff"/, '走 Rust 桥，不自己发 HTTP');
});

test('Rust 按 scope 选 git-diff 端点并编码参数，JS 端点接受同一组 scope', () => {
  const bridge = readFileSync(new URL('../app/src-tauri/src/native_bridge.rs', import.meta.url), 'utf8');
  const rust = readFileSync(new URL('../app/src-tauri/src/lib.rs', import.meta.url), 'utf8');
  assert.match(bridge, /"shell\.fetchDiff"\s*=>\s*Some\(Method::FetchDiff\)/, 'bridge 路由 fetchDiff');
  assert.match(bridge, /Method::FetchDiff[\s\S]{0,300}"gitPath"[\s\S]{0,200}"scope"/, 'bridge 透传 gitPath 与 scope');
  assert.match(rust, /const GIT_DIFF_PATH: &str = "\/__dsh-pocket\/git-diff"/, 'Rust 持有 git-diff 端点常量');
  assert.match(rust, /scope == "staged" \|\| scope == "unstaged"/, 'Rust 只认两个 scope');
  assert.match(rust, /GIT_DIFF_PATH, urlencode\(path_value\), urlencode\(scope\)/, 'path 与 scope 都编码进 URL');
  assert.doesNotMatch(nativeSource(), /GIT_DIFF_PATH/, 'Kotlin 侧不再持有端点常量');
});

test('JS git-diff 端点消费 staged / unstaged，回包带 hunks 与 text', async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'gitdiff-'));
  const file = path.join(tmp, 'a.js');
  writeFileSync(file, 'const a=1;');
  const calls = [];
  const handler = gitMod.createGitDiffEndpoint({
    diff: (abs, scope) => { calls.push([abs, scope]); return { kind: 'text', path: abs, hunks: HUNKS, text: '@@ -1 +1 @@\n-b\n+a' }; },
    isAllowed: (abs) => abs.startsWith(path.resolve(tmp) + path.sep),
  });
  const out = { code: null, body: null, writeHead(c) { this.code = c; }, end(b) { this.body = b; } };
  await handler({ method: 'GET', url: gitMod.GIT_DIFF_PATH + '?path=' + encodeURIComponent(file) + '&scope=staged', headers: {} }, out);
  assert.equal(out.code, 200);
  assert.deepEqual(calls, [[file, 'staged']], 'gitScope 原样透传');
  const body = JSON.parse(out.body);
  assert.deepEqual(body.hunks, HUNKS);
  assert.match(body.text, /@@ -1 \+1 @@/);
});
