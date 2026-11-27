// 三处原生细修的守卫：不支持预览直接提示、HTTP 错误不成 JSON 黑屏、
// 首屏空态去掉插画背景与副标题、冷启动恢复会话在首页内嵌加载。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const D = 'app/src-tauri/android/native/';
const shell = read(D + 'NativeShell.kt');
const home = read(D + 'NativeHomeView.kt');

const previewBody = () => shell.slice(
  shell.indexOf('override fun showArtifactPreview'),
  shell.indexOf('private fun closeArtifactPreview'),
);

test('产物预览先判扩展名，不支持直接提示不开 WebView', () => {
  const body = previewBody();
  assert.match(body, /RightDrawerView\.isPreviewable\(name\)/,
    '预览入口必须复用产物抽屉的扩展名白名单');
  assert.match(body, /if \(!RightDrawerView\.isPreviewable\(name\)\)/,
    '不支持的文件必须早退');
  const at = body.indexOf('if (!RightDrawerView.isPreviewable(name))');
  assert.match(body.slice(at, at + 260), /flash\(/,
    '早退前要给用户明确提示，不能静默');
  assert.ok(body.indexOf('loadUrl(url)') > at,
    '早退必须发生在 loadUrl 之前，否则仍会弹黑屏');
});

test('预览 WebView 收到 4xx 就关层并提示，不让 JSON 错误页露出', () => {
  const body = previewBody();
  assert.match(body, /onReceivedHttpError/, '必须监听 HTTP 错误响应');
  const at = body.indexOf('onReceivedHttpError');
  assert.match(body.slice(at, at + 600), /closeArtifactPreview/,
    '403 path-outside-workspace 这类响应要关掉预览层');
  assert.match(body.slice(at, at + 600), /flash\(/,
    '关层同时给文字提示');
});

test('HTTP 错误只拦主文档，子资源 404 不关预览层', () => {
  const body = previewBody();
  const at = body.indexOf('onReceivedHttpError');
  const cb = body.slice(at, at + 900);
  assert.match(cb, /isForMainFrame/,
    'favicon 等子资源 404 不能把预览层关掉，必须只看主文档');
  assert.match(cb, /statusCode/,
    '只处理 4xx 主文档，别把重定向等响应也算失败');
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
