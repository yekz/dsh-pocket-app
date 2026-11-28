'use strict';
// 原生产物预览/下载守卫：确认 Kotlin 侧接线不被静默拆掉，WebView 预览不再回来。
// 与 native-shell.test.js 同款源码断言（Kotlin 不在 node:test 的编译范围）。
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { nativeSource, readNative } from '../helpers/native-source.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const right = readNative('RightDrawerView.kt');
const shell = readNative('NativeShell.kt');
const actions = readNative('ShellActions.kt');
const viewer = readNative('CodeViewerView.kt');
const all = nativeSource();
const artifacts = read('lib/artifacts.mjs');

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

test('产物按扩展名分流：可预览进原生查看器，其余走下载', () => {
  assert.match(right, /isPreviewable/, '抽屉必须按扩展名判定是否可预览');
  const gitRow = bodyOf(right, 'private fun gitRow(');
  const artifactRow = bodyOf(right, 'private fun artifactRow(');
  assert.match(gitRow, /val preview = isPreviewable\(display\)/, 'Git 行按扩展名判定');
  assert.match(gitRow, /if \(preview\) shell\.openArtifact\(display, abs, scope/, '可预览 Git 文件进原生查看器');
  assert.match(gitRow, /else shell\.downloadArtifact\(url, display\)/, '其他 Git 文件走 App 内下载');
  assert.match(artifactRow, /if \(isPreviewable\(display\)\)/, '产物行按扩展名判定');
  assert.match(artifactRow, /shell\.openArtifact\(display, a\.path/, '可预览产物进原生查看器');
  assert.match(artifactRow, /shell\.downloadArtifact\(url, display\)/, '其他产物走 App 内下载');
  assert.doesNotMatch(gitRow + artifactRow, /openExternal\(url\)/, '不再 ACTION_VIEW 打开网页');
});

test('下载端点常量仍是唯一权威，预览端点常量与模块都已删除', () => {
  assert.equal((artifacts.match(/FILE_DOWNLOAD_PATH\s*=\s*'\/__dsh-pocket\/file'/g) || []).length, 1);
  assert.match(right, /const val FILE_DOWNLOAD_PATH = "\/__dsh-pocket\/file"/, 'Kotlin 下载端点与 JS 同值');
  assert.doesNotMatch(artifacts, /ARTIFACT_PREVIEW_PATH/, 'JS 侧不再有预览端点');
  assert.doesNotMatch(all, /ARTIFACT_PREVIEW_PATH|CHANGES_DIFF_PATH|GIT_DIFF_PATH/, 'Kotlin 侧不再持有端点常量');
  for (const rel of [
    'lib/artifact-preview.mjs',
    'lib/artifact-preview-entry.js',
    'lib/artifact-preview-vendor.js',
    'tools/build-artifact-preview.mjs',
  ]) {
    assert.equal(existsSync(new URL(`../../${rel}`, import.meta.url)), false, `${rel} 必须删除`);
  }
});

test('原生查看器避开状态栏，顶栏不被压住', () => {
  assert.match(viewer, /ViewCompat\.setOnApplyWindowInsetsListener\(this\)/, '监听系统 inset');
  assert.match(viewer, /WindowInsetsCompat\.Type\.statusBars\(\)\)\.top/, '只取状态栏高度');
  assert.match(viewer, /it\.topMargin = top/, '让出的高度落到顶栏容器');
  assert.match(viewer, /ViewCompat\.requestApplyInsets\(this\)/, '首帧也要拿到 inset');
  assert.match(viewer, /Theme\.palette\(activity\)/, '明暗配色跟随主题');
});

test('右滑/返回键先收查看器，不把下面的抽屉一起收掉', () => {
  assert.match(shell, /fun swipeBackPageOpen\(\): Boolean = codeViewer != null/, '查看器打开时接管横滑返回');
  assert.match(shell, /if \(codeViewer != null\)[\s\S]{0,160}closeCodeViewer\(\)[\s\S]{0,80}return true/,
    'handleBack 先关查看器');
  assert.match(viewer, /setOnClickListener \{ onClose\(\) \}/, '顶栏返回也走同一条关闭路径');
});

test('无 WebView 预览残留：不再加载预览页、覆盖层或 HTML 渲染脚本', () => {
  assert.doesNotMatch(all,
    /showArtifactPreview|closeArtifactPreview|previewOverlayOpen|previewStatusBarRestore|buildPreviewHtml/,
    'WebView 预览覆盖层的入口与状态全部移除');
  assert.doesNotMatch(viewer, /android\.webkit\.WebView|loadUrl\(|loadData\(|onReceivedHttpError/,
    'CodeViewerView 是纯原生 View');
  assert.match(actions, /fun openArtifact\(/, '统一入口只剩 openArtifact');
});

test('其他文件用 App 内 DownloadManager 真下载，不再 ACTION_VIEW 打开网页', () => {
  assert.match(shell, /DownloadManager/, 'NativeShell 必须用系统 DownloadManager');
  assert.match(shell, /downloadArtifact/, 'NativeShell 必须实现 downloadArtifact');
  assert.match(actions, /fun downloadArtifact/, 'ShellActions 必须声明下载入口');
});

test('Artifact 数据类带 sessionId/index，原生入口透传 diff 坐标', () => {
  const models = readNative('Models.kt');
  assert.match(models, /val sessionId: String/, 'Artifact 必须有 sessionId 字段');
  assert.match(models, /val index: Int/, 'Artifact 必须有 index 字段');
  const row = bodyOf(right, 'private fun artifactRow(');
  assert.match(row, /a\.sessionId/, '原生行读 sessionId');
  assert.match(row, /a\.index/, '原生行读 index');
  assert.match(row, /a\.seq\.toString\(\)/, '原生行读 seq');
  assert.match(row, /shell\.openArtifact\(display, a\.path, "", sid, seq, idx\)/, '坐标进统一入口');
});

test('diff 取数走已路由的 shell.fetchDiff，回包文本进原生查看器', () => {
  assert.match(actions, /fun fetchDiff\(/, 'ShellActions 声明取 diff');
  assert.match(shell, /override fun fetchDiff\(/, 'NativeShell 实现取 diff');
  const fetch = bodyOf(shell, 'override fun fetchDiff(');
  assert.match(fetch, /NativeShellBridge\.submit\("shell\.fetchDiff"/, '走已路由的 bridge');
  assert.match(all, /"shell\.fetchDiff"/, 'Kotlin 侧确实调用该命令');
  const bridge = read('app/src-tauri/src/native_bridge.rs');
  assert.match(bridge, /"shell\.fetchDiff"\s*=>\s*Some\(Method::FetchDiff\)/, 'Rust 侧能路由');
  assert.match(viewer, /DiffRender\.render\(palette, diffText\)/, '最终交给原生 diff 渲染');
});
