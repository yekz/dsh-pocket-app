// 原生聊天页「文件点击 → App 内预览页」接线守卫。
// Kotlin 不在 node:test 的编译范围，这里钉住分流逻辑与 URL 拼法的结构，防止被静默改回 openExternal。
// 覆盖：Markdown 正文/思考/工具流的链接分流、read 卡路径可点、edit 卡路径可点。
import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

const all = nativeSource();
const view = readNative('NativeChatView.kt');
const readRender = readNative('ReadRender.kt');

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

test('聊天页有统一的链接分流：本地文件走预览，http(s)/mailto/tel 走系统', () => {
  assert.match(all, /fun handleChatLink\(/, '必须有统一链接分流入口');
  const handler = bodyOf(view, 'private fun handleChatLink(');
  assert.match(handler, /showArtifactPreview/, '文件路径必须打开 App 内预览页');
  assert.match(handler, /openExternal/, '外部 scheme 仍交给系统');
  assert.match(handler, /startsWith\("http:\/\/"\)/, 'http 要显式识别');
  assert.match(handler, /"https:\/\/"|startsWith\("https/, 'https 要显式识别');
  assert.match(handler, /mailto|tel/, 'mailto/tel 不能误判成文件');
});

test('预览 URL 复用预览端点常量，path/name 都做 Uri.encode', () => {
  assert.match(all, /fun artifactPreviewUrl\(/, '必须有预览 URL 拼装函数');
  const url = bodyOf(view, 'private fun artifactPreviewUrl(');
  assert.match(url, /ARTIFACT_PREVIEW_PATH/, '必须用预览端点常量');
  assert.match(url, /Uri\.encode/, 'path/name 必须编码');
  assert.match(all, /relayPort[\s\S]{0,200}hostFor|artifactBaseUrl[\s\S]{0,300}relayPort/,
    'base 必须取当前线路回环地址');
});

test('四处 Markdown onLink 全部接到分流入口，不再裸调 openExternal', () => {
  assert.equal((view.match(/onLink = \{ url -> handleChatLink\(url\) \}/g) ?? []).length >= 4, true,
    'turnRenderer、历史正文、思考、上下文注入四处都要接 handleChatLink');
  assert.equal((view.match(/onLink = \{ url -> shell\.openExternal\(url\) \}/g) ?? []).length, 0,
    '不允许任何 onLink 直接 openExternal');
});

test('read 卡头部路径可点：render 接受 onPath 回调并挂 ClickableSpan', () => {
  assert.match(readRender, /onPath: \(\(String\) -> Unit\)\?/, 'ReadRender.render 要接受路径点击回调');
  const render = bodyOf(readRender, 'fun render(');
  assert.match(render, /ClickableSpan/, '路径要挂可点击 span');
  assert.match(render, /onPath\(/, '点击要把路径交给回调');
  // movement method 由持有 TextView 的聊天页挂，ReadRender 只返回 CharSequence。
  const body = bodyOf(view, 'private fun applyToolResult(');
  assert.match(body, /movementMethod = LinkMovementMethod\.getInstance\(\)/, 'read 卡 TextView 要挂 movement method');
});

test('edit/diff 卡从 args 取 path 并挂点击，打开 App 内预览', () => {
  const body = bodyOf(view, 'private fun applyToolResult(');
  assert.match(body, /hasDiff/, '进入 diff 分支');
  assert.match(body, /pathFromArgs\(/, '从工具参数取文件路径');
  const pathFn = bodyOf(view, 'private fun pathFromArgs(');
  assert.match(pathFn, /"path"[\s\S]{0,120}"file_path"|"file_path"/, '解析路径字段');
  assert.match(body, /clickablePathHeader\(/, 'diff 卡挂可点路径头');
  const header = bodyOf(view, 'private fun clickablePathHeader(');
  assert.match(header, /ClickableSpan/, '给路径控件挂点击');
  assert.match(header, /openFilePath\(/, '点击要打开预览页');
});
