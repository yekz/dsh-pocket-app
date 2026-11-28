'use strict';
/**
 * L33-B：产物 diff 的端到端（接口层 + 原生接线）。
 * 从 changes.summary 构造 changed 产物 → Kotlin 把 sessionId/seq/index 交给
 * openArtifact → Rust 按同一组坐标取 diff → JS 端点回 hunks + unified text →
 * CodeViewerView 渲染文本。真机手势不在此层，这里钉住数据链与坐标一致性。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readNative } from './helpers/native-source.js';

const arts = await import(new URL('../lib/artifacts.mjs', import.meta.url).href);
const diffMod = await import(new URL('../lib/artifacts-diff.mjs', import.meta.url).href);
const { hunksToUnifiedText } = await import(new URL('../lib/native/diff.mjs', import.meta.url).href);

function res() {
  return { code: null, headers: null, body: null,
    writeHead(c, h) { this.code = c; this.headers = h; }, end(b) { this.body = b; } };
}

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

test('changed 产物带齐坐标，原生入口把坐标传给 openArtifact（全链）', async () => {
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

  // ② Kotlin 抽屉把同一组坐标传进 openArtifact，不再拼预览 URL。
  const right = readNative('RightDrawerView.kt');
  const row = bodyOf(right, 'private fun artifactRow(');
  assert.match(row, /if \(a\.sessionId\.isNotEmpty\(\) && a\.index >= 0\)/, '坐标齐全才取 diff');
  assert.match(row, /seq = a\.seq\.toString\(\)/, 'seq 来自产物快照');
  assert.match(row, /idx = a\.index\.toString\(\)/, 'index 来自产物快照');
  assert.match(row, /shell\.openArtifact\(display, a\.path, "", sid, seq, idx\)/, '坐标进原生入口');
  assert.doesNotMatch(row, /ARTIFACT_PREVIEW_PATH|gitScope=|sessionId=/, '不再拼 URL query');

  // ③ NativeShell 按坐标先拉内容再取 diff，最后把 diff 文本交给查看器。
  const shell = readNative('NativeShell.kt');
  const open = bodyOf(shell, 'override fun openArtifact(');
  assert.match(open, /fetchFile\(machine, path, name\)/, '先拉文件内容');
  assert.match(open, /fetchDiff\(machine, path, gitScope, sessionId, seq, index\)/, '再按同一组坐标取 diff');
  assert.match(open, /showCodeViewer\(name, path, diff\)/, 'diff 文本进原生查看器');
  assert.match(readNative('CodeViewerView.kt'), /DiffRender\.render\(palette, diffText\)/, '原生渲染 diff 文本');
});

test('diff 端点按同一组坐标返回 hunks + unified text，坐标不串位', async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'diff-e2e-'));
  const file = path.join(tmp, 'app.js');
  writeFileSync(file, 'const a=1;\n');
  const SESSION = 'session-e2e';
  const SEQ = 9;
  const HUNKS = [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-old', '+const a=1;'] }];

  const calls = [];
  const handler = diffMod.createChangesDiffEndpoint({
    diff: (sid, seq, index) => { calls.push([sid, seq, index]); return { kind: 'text', path: file, hunks: HUNKS }; },
    isAllowed: (abs) => abs.startsWith(path.resolve(tmp) + path.sep),
  });
  const out = res();
  const q = 'sessionId=' + SESSION + '&seq=' + SEQ + '&index=0';
  await handler({ method: 'GET', url: diffMod.CHANGES_DIFF_PATH + '?' + q, headers: {} }, out);
  assert.equal(out.code, 200);
  assert.deepEqual(calls, [[SESSION, SEQ, 0]], 'Rust 拼的坐标能被 JS 端点消费');
  const body = JSON.parse(out.body);
  assert.deepEqual(body.hunks, HUNKS, 'hunks 载荷仍在');
  assert.equal(body.text, hunksToUnifiedText(HUNKS), 'unified text 与 hunks 同源');
  assert.match(body.text, /\+const a=1;/, '红绿行到达原生渲染器');
});

test('Rust 用同一组坐标拼 changes-diff URL，并把文本装进 diff 字段', () => {
  const rust = readFileSync(new URL('../app/src-tauri/src/lib.rs', import.meta.url), 'utf8');
  const bridge = readFileSync(new URL('../app/src-tauri/src/native_bridge.rs', import.meta.url), 'utf8');
  assert.match(rust, /const CHANGES_DIFF_PATH: &str = "\/__dsh-pocket\/changes-diff"/);
  assert.match(rust, /CHANGES_DIFF_PATH, urlencode\(session_id\), urlencode\(seq\), urlencode\(index\)/,
    '三个坐标都编码进 URL，顺序与 JS 端点一致');
  assert.match(bridge, /"ok": true, "diff": diff/, 'Rust 把文本交给 Kotlin 的 diff 字段');
  assert.match(readNative('NativeShell.kt'), /optString\("diff", ""\)/, 'Kotlin 只认这个字段');
});

test('未带齐坐标的交付产物只预览，不取 diff', () => {
  const right = readNative('RightDrawerView.kt');
  const row = bodyOf(right, 'private fun artifactRow(');
  assert.match(row, /sid = ""[\s\S]{0,120}seq = ""[\s\S]{0,120}idx = ""/, '旧快照缺坐标时清空三元组');
  const shell = readNative('NativeShell.kt');
  const open = bodyOf(shell, 'override fun openArtifact(');
  assert.match(open, /val hasDiff = gitScope\.isNotEmpty\(\) \|\| \(sessionId\.isNotEmpty\(\) && seq\.isNotEmpty\(\) && index\.isNotEmpty\(\)\)/,
    '坐标不齐就不取 diff');
  assert.match(open, /if \(!hasDiff\)[\s\S]{0,160}showCodeViewer\(name, path, ""\)/,
    '只显示文件预览态');
});
