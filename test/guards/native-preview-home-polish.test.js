// 三处原生细修的守卫：不支持预览直接提示、HTTP 错误不成 JSON 黑屏、
// 首屏空态去掉插画背景与副标题、冷启动恢复会话在首页内嵌加载。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const D = 'app/src-tauri/android/native/';
const shell = read(D + 'NativeShell.kt');
const chat = read(D + 'NativeChatView.kt');
const home = read(D + 'NativeHomeView.kt');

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

test('产物预览先判扩展名，不支持直接提示不开查看器', () => {
  const body = bodyOf(chat, 'private fun openFilePath(');
  assert.match(body, /RightDrawerView\.isPreviewable\(raw\)/,
    '预览入口必须复用产物抽屉的扩展名白名单');
  assert.match(body, /if \(!RightDrawerView\.isPreviewable\(raw\)\)/,
    '不支持的文件必须早退');
  const at = body.indexOf('if (!RightDrawerView.isPreviewable(raw))');
  assert.match(body.slice(at, at + 260), /flash\(/,
    '早退前要给用户明确提示，不能静默');
  assert.ok(body.indexOf('fetchFile(') > at,
    '早退必须发生在拉取文件内容之前，否则会白拉一遍');
});

test('取数失败就提示并停住，不让 JSON 错误页露给用户', () => {
  const body = bodyOf(chat, 'private fun openFilePath(');
  assert.match(body, /optBoolean\("ok", false\)/, '按回包 ok 字段判断成功');
  const at = body.indexOf('optBoolean("ok", false)');
  assert.match(body.slice(at, at + 420), /flash\(/, '失败要给文字提示');
  assert.match(body.slice(at, at + 420), /return@fetchFile/, '失败不能继续开查看器');
  const open = bodyOf(shell, 'override fun openArtifact(');
  assert.match(open, /optBoolean\("ok"\)/, '统一入口也判 ok');
  assert.match(open, /flash\("打不开文件：/, '统一入口失败也有提示');
  assert.doesNotMatch(chat + shell, /onReceivedHttpError|closeArtifactPreview/,
    '不再靠 WebView 错误回调关层');
});

test('错误判定只看取数回包，不再被子资源响应干扰', () => {
  const body = bodyOf(chat, 'private fun openFilePath(');
  assert.match(body, /obj\?\.optString\("error", ""\)/, '错误文案来自回包的 error 字段');
  assert.match(body, /"拉取失败"/, '没有 error 字段时给兜底文案');
  assert.doesNotMatch(chat + shell, /isForMainFrame|statusCode|onReceivedHttpError/,
    '纯原生查看器没有主文档/子资源之分，不靠 HTTP 响应回调判断');
});

test('首屏电脑插画不再画深色圆角底', () => {
  const art = home.slice(home.indexOf('private class HomeArt'));
  const draw = art.slice(art.indexOf('override fun onDraw'));
  assert.doesNotMatch(draw, /fill\.color = p\.surface2/,
    '插画底下不应再有 surface2 填充');
  assert.equal((draw.match(/canvas\.drawRoundRect/g) || []).length, 1,
    '只留终端窗口那一圈描边，不画背景方块');
});

test('首屏空态不再画第二行说明', () => {
  assert.doesNotMatch(home, /emptySub\.text = /, '不再给副标题赋值');
  assert.doesNotMatch(home, /addView\(emptySub/, '副标题不再进入空态布局');
});

test('冷启动恢复会话期间首页内嵌加载，不再盖全屏遮罩', () => {
  const restore = shell.slice(shell.indexOf('private fun restoreNativeChatOnBoot'));
  assert.match(restore.slice(0, 700), /showBootLoading\(\)/,
    '立待办标记后要显示加载态');
  const show = shell.slice(
    shell.indexOf('private fun showBootLoading'),
    shell.indexOf('private fun hideBootLoading'),
  );
  assert.match(show, /homeView\?\.setLoading\(true\)/,
    '开始恢复时只切首页内的加载态');
  assert.doesNotMatch(show, /host\.addView/,
    '不能再往 host 加一层全屏 View');
  assert.doesNotMatch(show, /MATCH_PARENT/,
    '加载不能铺满整个 host');
  assert.match(show, /postDelayed[\s\S]{0,200}hideBootLoading\(\)/,
    '快照一直不到时要有超时兜底，不能永久转圈');

  const hide = shell.slice(
    shell.indexOf('private fun hideBootLoading'),
    shell.indexOf('会话快照到齐后补开原生聊天页'),
  );
  assert.match(hide, /homeView\?\.setLoading\(false\)/,
    '收起时只把首页切回常态');

  const maybe = shell.slice(shell.indexOf('private fun maybeOpenNativeChatOnBoot'));
  assert.match(maybe.slice(0, 900), /hideBootLoading\(\)/,
    '恢复结束要收起加载态');

  assert.match(home, /fun setLoading\(loading: Boolean\)/,
    '首页要提供加载态入口');
  assert.match(home, /ProgressBar\(activity\)\.apply \{ isIndeterminate = true \}/,
    '进度条要转起来，不能是静态图');
  const loading = home.slice(home.indexOf('fun setLoading(loading: Boolean)'));
  assert.match(loading, /正在打开上次的会话/, '加载态要有文案');
  assert.match(loading, /art\.visibility[^\n]{0,60}View\.GONE/,
    '加载时收起插画，避免与加载文案冲突');
  assert.doesNotMatch(loading, /removeAllViews|removeView/,
    '加载态不能拆掉选择电脑等按钮');
});
