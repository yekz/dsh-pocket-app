// 原生代码查看器守卫：按 design/code-viewer-polish 的双态布局，
// 工作区内文件下载到 App 私有目录后本地渲染，不依赖 WebView。
import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

const all = nativeSource();
const shell = readNative('NativeShell.kt');
const actions = readNative('ShellActions.kt');
const view = readNative('NativeChatView.kt');
const bridge = readNative('NativeShellBridge.kt');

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

test('ShellActions 声明原生查看器与文件拉取', () => {
  assert.match(actions, /fun showCodeViewer\(/, '要声明打开原生查看器');
  assert.match(actions, /fun fetchFile\(/, '要声明拉取文件内容');
  assert.match(shell, /override fun showCodeViewer\(/, 'NativeShell 要实现查看器');
  assert.match(shell, /override fun fetchFile\(/, 'NativeShell 要实现拉取');
});

test('文件拉取走 Rust bridge 的 shell.fetchFile，不自己拼 token', () => {
  const body = bodyOf(shell, 'override fun fetchFile(');
  assert.match(body, /shell\.fetchFile/, '走 bridge 命令');
  assert.match(body, /serverId/, '带机器 id 让 Rust 选线路');
  assert.doesNotMatch(body, /token=/, 'Kotlin 不碰凭据');
  assert.match(bridge, /shell\.fetchFile|NativeShellBridge/, 'bridge 通道复用');
});

test('原生查看器有 preview/diff 双态，复用现有渲染器', () => {
  assert.match(all, /class CodeViewerView/, '要有独立原生查看器类');
  assert.match(all, /preview|diff/, '要有双态');
  assert.match(all, /CodeHighlight|JsonHighlight/, '复用代码高亮');
  assert.match(all, /DiffRender/, '复用 diff 渲染');
  assert.match(all, /SegmentBar|segmented|段控件/, '要有切换控件');
});

test('查看器落盘到 App 私有目录，不是系统下载目录', () => {
  const body = bodyOf(shell, 'override fun showCodeViewer(');
  assert.match(body, /filesDir|cacheDir|openFileOutput/, '写到 App 私有目录');
  assert.doesNotMatch(body, /DIRECTORY_DOWNLOADS/, '不写系统下载目录');
});

test('聊天页点击改接原生查看器：先拉取再展示，失败给提示而非 JSON 页', () => {
  const body = bodyOf(view, 'private fun openFilePath(');
  assert.match(body, /fetchFile/, '先拉取文件内容');
  assert.match(body, /showCodeViewer/, '成功后开原生查看器');
  assert.match(body, /flash\(/, '失败给明确提示');
  assert.doesNotMatch(body, /showArtifactPreview/, '不再用 WebView 预览本地文件');
});
