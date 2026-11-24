// 原生会话图片条守卫（先红）：图片条是 composer 的第一个子行、空时 GONE，
// 字节按 attachmentId 现取，点缩略图开可翻页的全屏查看；换会话必须清干净。
// 本仓无 JVM，Kotlin 行为靠 MuMu 真机验证，这里钉结构不被改回「不显示」或压住输入。

import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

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

test('图片条是输入框上方的独立子行，不塞进输入 box 也不浮层压列表', () => {
  assert.match(chat, /sessionImageStrip = LinearLayout\(/, '要建会话图片条');
  assert.match(chat, /composer\.addView\(sessionImageStrip, 0,/, '必须是 composer 第一子行，才能贴在输入区上方');
  assert.doesNotMatch(chat, /box\.addView\(sessionImageStrip/, '塞进输入 box 会顶动输入框高度');
  assert.match(chat, /HorizontalScrollView\(activity\)/, '多图横排可滑');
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
  assert.match(render, /contentDescription/, '缩略图要有可读标签');
});

test('点图看大图：可翻页、越界不动，关闭时只回收对话框独占位图', () => {
  const viewer = bodyOf(chatView, 'private fun showSessionImage(');
  assert.match(viewer, /Dialog\(activity\)/, '全屏查看用 Dialog');
  assert.match(viewer, /MATCH_PARENT, ViewGroup\.LayoutParams\.MATCH_PARENT/, 'Dialog 铺满整屏');
  assert.match(viewer, /stepSessionImage\(/, '支持前后翻页');
  const step = bodyOf(chatView, 'private fun stepSessionImage(');
  assert.match(step, /if \(next < 0 \|\| next >= sessionImages\.size\) return/, '越界不动');
  assert.match(bodyOf(chatView, 'private fun refreshSessionViewer('), /decodeFull\(/, '大图复用已有采样解码');
  assert.match(viewer, /recycle\(\)/, '关闭时回收对话框独占位图');
  assert.match(viewer, /setOnDismissListener/, '回收挂在关闭回调上');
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
