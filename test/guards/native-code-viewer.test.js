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

test('查看器读 App 私有目录的本地副本，不是系统下载目录', () => {
  const body = bodyOf(shell, 'override fun showCodeViewer(');
  assert.match(body, /CodeViewCache\.read\(/, '读统一缓存对象');
  assert.match(readNative('CodeViewCache.kt'), /context\.filesDir/, '副本写 App 私有目录');
  assert.doesNotMatch(body, /DIRECTORY_DOWNLOADS/, '不读系统下载目录');
});

test('聊天页点击改接原生查看器：先拉取再展示，失败给提示而非 JSON 页', () => {
  const body = bodyOf(view, 'private fun openFilePath(');
  assert.match(body, /fetchFile/, '先拉取文件内容');
  assert.match(body, /showCodeViewer/, '成功后开原生查看器');
  assert.match(body, /flash\(/, '失败给明确提示');
  assert.doesNotMatch(body, /showArtifactPreview/, '不再用 WebView 预览本地文件');
});

test('缓存键由 CodeViewCache 单点生成：拉取端写入键与查看器读取键相等', () => {
  const cache = readNative('CodeViewCache.kt');
  assert.match(cache, /private fun keyOf\(path: String\)/, '键的生成只留一处');
  assert.match(cache, /replace\(Regex\(/, '完整路径展平规则由缓存单点持有');
  assert.match(cache, /\.machine/, '旁车文件记机器 id，旧条目按当前电脑归属');
  const fetch = bodyOf(shell, 'override fun fetchFile(');
  const read = bodyOf(shell, 'override fun showCodeViewer(');
  const chat = bodyOf(view, 'private fun openFilePath(');
  assert.match(fetch, /CodeViewCache\.store\(/, 'shell 拉取端走统一写入');
  assert.match(read, /CodeViewCache\.read\(/, '查看器走同一个键的读取口');
  assert.match(chat, /CodeViewCache\.store\(/, '聊天页拉取端也走统一写入');
  assert.doesNotMatch(fetch + read + chat, /"code-view\/" \+/, '不允许再手拼缓存路径');
});
