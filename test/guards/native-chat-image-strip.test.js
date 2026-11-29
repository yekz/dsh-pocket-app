// 原生会话图片条守卫（先红）：图片条是总结条的最后一子行、空时 GONE，
// 字节按 attachmentId 现取，点缩略图开可翻页的全屏查看；换会话必须清干净。
// 本仓无 JVM，Kotlin 行为靠 MuMu 真机验证，这里钉结构不被改回「不显示」或压住输入。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeSource, readNative } from '../helpers/native-source.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');

const chat = nativeSource();
const chatView = readNative('NativeChatView.kt');

/** 截出整个函数体：按花括号配对，抗住内部嵌套块。 */
function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数：' + signature);
  const open = source.indexOf('{', start + signature.length);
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

test('图片条是总结条的最后一子行，不塞进输入 box 也不浮层压列表', () => {
  assert.match(chat, /sessionImageStrip = FrameLayout\(/, '外层用 FrameLayout 才能让 +N 角标压在滚动区右侧');
  const agentsAt = chat.indexOf('addView(summaryAgents, LinearLayout.LayoutParams(');
  const imageAt = chat.indexOf('summaryStrip.addView(sessionImageStrip, LinearLayout.LayoutParams(');
  assert.ok(agentsAt >= 0 && imageAt > agentsAt, '图片条挂在子代理行之后，是总结条最后一行');
  assert.match(chat, /composer\.addView\(queueDock, 0,/, '排队坞是 composer 第一子行');
  assert.match(chat, /composer\.addView\(summaryStrip, 1,/, '总结条排在坞之后，贴在输入区上方');
  assert.doesNotMatch(chat, /composer\.addView\(sessionImageStrip/, '图片条不再直接挂 composer');
  assert.doesNotMatch(chat, /box\.addView\(sessionImageStrip/, '塞进输入 box 会顶动输入框高度');
  assert.match(chat, /HorizontalScrollView\(activity\)/, '多图横排可滑');
  assert.match(chat, /isHorizontalScrollBarEnabled = false/, '横滑但不显示滚动条');
  assert.match(chat, /sessionImageStrip\.visibility = View\.GONE/, '无图时不占位');
});

test('图片清单来自 history 响应的 images，且回调仍按会话过滤', () => {
  const load = bodyOf(chatView, 'private fun loadHistory(');
  assert.match(load, /optJSONArray\("images"\)/, 'history 响应要带图片引用清单');
  assert.match(load, /session\.belongsTo\(sessionId\)/, '跨会话回调不能画进新会话');
  assert.match(load, /renderSessionImages\(/, '清单交给独立渲染函数');
  assert.match(chatView, /fetchImages\(/, '一轮结束或自己发图后要重取清单');
  assert.match(bodyOf(chatView, 'private fun renderSessionImages('), /session\.belongsTo\(/, '异步缩略图回调也要认会话');
});

test('缩略图按引用现取字节、后台采样解码，失败留占位', () => {
  const render = bodyOf(chatView, 'private fun renderSessionImages(');
  assert.match(render, /NativeAttachment\.fetch\(/, '字节按需取，不跟历史一起搬');
  assert.match(render, /decodeThumb\(/, '缩略图走已有的 inSampleSize 解码');
  assert.match(render, /Thread\(/, '解码不能在 UI 线程');
  assert.match(bodyOf(chatView, 'private fun sessionThumbView('), /contentDescription/, '缩略图要有可读标签');
});

test('会话图条缩略图固定高度、宽度按各自宽高比，查看器同一套', () => {
  const render = bodyOf(chatView, 'private fun renderSessionImages(');
  assert.match(render, /thumbParams\(cached, stripHeightPx, index > 0\)/, '按每张自己的宽高比定宽');
  assert.doesNotMatch(render, /crop = true/, '不再统一裁切');
  assert.match(chatView, /SESSION_STRIP_HEIGHT_DP = 38f/, '固定高 38dp');
  assert.doesNotMatch(chatView, /SESSION_STRIP_WIDTH_DP/, '不再写死统一宽度');
  const view = bodyOf(chatView, 'private fun sessionThumbView(');
  assert.match(view, /scaleType = if \(crop\) ImageView\.ScaleType\.CENTER_CROP else ImageView\.ScaleType\.FIT_CENTER/,
    '会话图条居中裁切，查看器保留整张图');
  assert.match(chatView, /fixedWidthPx: Int\? = null/, '会话图条传固定宽度，查看器仍传空');
  const params = bodyOf(chatView, 'private fun thumbParams(');
  assert.match(params, /bitmap\.width[\s\S]{0,120}?bitmap\.height/, '查看器宽度仍按真实宽高比算');
  const viewer = bodyOf(chatView, 'private fun renderViewerStrip(');
  assert.doesNotMatch(viewer, /crop = true/, '查看器图带不裁成方框');
});

test('超出屏幕的图不显示滚动条，右侧 +N 报未铺出的张数并可点跳转', () => {
  const render = bodyOf(chatView, 'private fun renderSessionImages(');
  assert.match(render, /refreshSessionImageMore\(/, '渲染时更新 +N 角标');
  const more = bodyOf(chatView, 'private fun refreshSessionImageMore(');
  assert.match(more, /measure/, '用实测可见宽度算未铺出的张数');
  assert.match(more, /"\+\$hidden"/, '角标文案是 +N 形式');
  assert.match(more, /sessionImageMore\.visibility = View\.GONE/, '没有溢出时角标藏起来');
  const jump = bodyOf(chatView, 'private fun scrollToFirstHiddenImage(');
  assert.match(jump, /smoothScrollTo/, '点角标滚到第一张未铺出的图');
});

test('查看器底部有可横滑图片带，当前张高亮、点选即切换', () => {
  const viewer = bodyOf(chatView, 'private fun showSessionImage(');
  assert.match(viewer, /viewerStrip/, '查看器底部建图片带');
  assert.match(bodyOf(chatView, 'private fun imageScrollView('), /isHorizontalScrollBarEnabled = false/, '图片带不显示滚动条');
  const render = bodyOf(chatView, 'private fun renderViewerStrip(');
  assert.match(render, /sessionThumbs/, '用会话缩略图缓存画图片带');
  assert.match(render, /sessionImageIndex/, '当前张由查看器下标决定高亮');
  assert.match(render, /selectSessionImage\(/, '点带内缩略图在当前 Dialog 内换张，不重开');
  assert.match(bodyOf(chatView, 'private fun refreshSessionViewer('), /renderViewerStrip\(/, '翻页后图片带跟着重画');
});

test('点图看大图：可翻页、越界不动，关闭时只回收对话框独占位图', () => {
  const viewer = bodyOf(chatView, 'private fun showSessionImage(');
  assert.match(viewer, /Dialog\(activity\)/, '全屏查看用 Dialog');
  assert.match(viewer, /MATCH_PARENT, ViewGroup\.LayoutParams\.MATCH_PARENT/, 'Dialog 铺满整屏');
  assert.match(viewer, /stepSessionImage\(/, '支持前后翻页');
  // stepSessionImage 是单行表达式体：bodyOf 抓不到花括号，直接看声明行。
  assert.match(chatView, /private fun stepSessionImage\([^)]*\) = selectSessionImage\(/, '翻页走统一的换张入口');
  const select = bodyOf(chatView, 'private fun selectSessionImage(');
  assert.match(select, /if \(index < 0 \|\| index >= viewerRefs\.size\) return/, '越界按查看器当前清单判');
  assert.match(select, /refreshSessionViewer\(/, '换张只刷新当前 Dialog，不重开');
  assert.match(bodyOf(chatView, 'private fun refreshSessionViewer('), /decodeFull\(/, '大图复用已有采样解码');
  assert.match(viewer, /recycle\(\)/, '关闭时回收对话框独占位图');
  assert.match(viewer, /setOnDismissListener/, '回收挂在关闭回调上');
});

test('横滑图片条不触发左右侧栏：起手锁住画布手势', () => {
  const scroller = bodyOf(chatView, 'private fun imageScrollView(');
  assert.match(scroller, /ACTION_DOWN/, '锁必须发生在起手那一刻');
  assert.match(scroller, /shell\.lockSwipe\(true\)/, '横滚容器起手就锁住 Activity 的画布横滑');
  assert.match(nativeSource(), /fun lockSwipe\(locked: Boolean\)/, '壳要有原生入口把锁传给 Activity');
  const shell = readNative('NativeShell.kt');
  assert.match(bodyOf(shell, 'override fun lockSwipe('), /MainActivity\)/,
    '原生入口要写到 Activity 那份 swipeLocked，不能各存一份');
  const patch = readFileSync(join(root, 'tools', 'patch-android-gradle.mjs'), 'utf8');
  assert.match(patch, /fun lockSwipe\(locked: Boolean\) \{\s*swipeLocked = locked\s*\}/,
    'Activity 上要有给原生视图用的公开入口，且与页面桥写同一个字段');
});

test('换会话、关页都清图片条与缓存，回到底部按钮跟着 composer 高度走', () => {
  const reset = bodyOf(chatView, 'private fun resetForSession(');
  assert.doesNotMatch(reset, /sessionImageStrip\.removeAllViews\(\)/, '外层 HorizontalScrollView 必须留着，renderSessionImages 靠它取 row');
  assert.match(reset, /clearSessionImageRow\(\)/, '换会话只清内层 row');
  assert.match(bodyOf(chatView, 'private fun clearSessionImageRow('), /removeAllViews\(\)/, '内层内容行要真的清空');
  assert.match(reset, /sessionImages\.clear\(\)/, '换会话清引用，不串图');
  assert.match(reset, /sessionThumbs\.clear\(\)/, '换会话清缩略图缓存');
  const close = bodyOf(chatView, 'fun close(');
  assert.match(close, /closeSessionImageDialog\(\)/, '关页收起大图');
  assert.match(bodyOf(chatView, 'private fun closeSessionImageDialog('), /sessionImageDialog\?\.dismiss\(\)/, '统一入口真正 dismiss');
  assert.match(chat, /toBottomBtn/, '回到底部按钮仍在 composer 布局变化后重算');
});
