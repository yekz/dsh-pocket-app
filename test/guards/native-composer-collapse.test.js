// 原生输入栏收起/展开守卫：默认只留底栏，点底栏展开输入框，发送成功收回。
// 加号选了图片后展开，附件还在时不收起；换会话先清附件再收回。
// 真机交互靠 MuMu 验收，这里钉住结构，防止改回「一进会话就常驻输入框」。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const view = readNative('NativeChatView.kt');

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

test('默认收起：只藏输入框，底栏可点开输入，统计行长驻', () => {
  assert.match(view, /composerExpanded\s*=|var composerExpanded/, '要有收起/展开状态');
  assert.match(view, /bar\.setOnClickListener\s*\{\s*expandComposer\(\)/, '点底栏空白处进入输入模式');
  assert.match(view, /override fun dispatchTouchEvent/, '点输入区外要能收起');
  assert.match(bodyOf(view, 'override fun dispatchTouchEvent('), /collapseComposer\(\)/, '点输入区外真正收起');
  const expand = bodyOf(view, 'private fun expandComposer(');
  assert.match(expand, /input\.visibility = View\.VISIBLE/, '展开时输入框出现');
  assert.match(expand, /composerMeta\.visibility = View\.VISIBLE/, '展开时统计行继续显示');
  assert.match(expand, /input\.requestFocus\(\)/, '展开即聚焦输入框');
  const collapse = bodyOf(view, 'private fun collapseComposer(');
  assert.match(collapse, /input\.visibility = View\.GONE/, '收起时输入框消失');
  assert.match(collapse, /composerMeta\.visibility = View\.VISIBLE/, '收起时统计行继续显示');
  assert.match(collapse, /attachScrollerRoot\.visibility = View\.GONE/, '收起时附件占位一起收掉');
  assert.match(collapse, /composerBox\.setPadding\(Theme\.dp\(activity, 10f\), Theme\.dp\(activity, 5f\), Theme\.dp\(activity, 10f\), Theme\.dp\(activity, 5f\)\)/,
    '发送按钮上下留白都是 5dp，不再留出空输入框的位置');
  assert.match(collapse, /topMargin = 0/, '底栏上方不再留输入框的间距');
});

test('发送成功收回；换会话与关页也回到收起态', () => {
  assert.match(bodyOf(view, 'private fun send('), /collapseComposer\(\)/, '发送后收回输入栏');
  assert.match(bodyOf(view, 'private fun resetForSession('), /collapseComposer\(\)/, '换会话回到收起态');
  assert.match(bodyOf(view, 'fun close()'), /collapseComposer\(\)/, '关页回到收起态');
});

test('加号选完图片就展开输入栏，附件还在时不许收起', () => {
  const picked = bodyOf(view, 'private fun onPicked(uris: List<Uri>)');
  assert.match(picked, /attachments\.addAll\(picked\)/, '选完先整批入附件列表');
  assert.match(picked, /expandComposer\(\)/, '选完图要把输入栏展开');
  const collapse = bodyOf(view, 'private fun collapseComposer(');
  assert.match(collapse, /if \(attachments\.isNotEmpty\(\)\) return/, '还有附件时不收起');
  const reset = bodyOf(view, 'private fun resetForSession(');
  assert.match(reset, /clearAttachments\(\)[\s\S]*collapseComposer\(\)/, '换会话先清附件才能收回');
});

test('图片条与输入卡左右对齐：固定 54×38dp，间隔 6dp，外侧再补 10dp', () => {
  const strip = view.slice(view.indexOf('sessionImageStrip = FrameLayout'), view.indexOf('summaryStrip.addView(sessionImageStrip'));
  assert.match(strip, /marginEnd = Theme\.dp\(activity, SESSION_MORE_RESERVE_DP\)/, '右侧给 +N 角标留位，不压住缩略图');
  assert.match(view, /SESSION_MORE_RESERVE_DP = 52f/, '留位常量按角标宽度给足');
  assert.match(view, /SESSION_STRIP_HEIGHT_DP = 38f/, '缩略图固定高 38dp');
  assert.doesNotMatch(view, /SESSION_STRIP_WIDTH_DP/, '缩略图宽度按各自宽高比，不再固定');
  assert.match(view, /SESSION_THUMB_GAP_DP = 6f/, '间隔保持 6dp');
  assert.doesNotMatch(view, /marginStart = Theme\.dp\(activity, SUMMARY_INSET_DP\)/, '总结条与输入卡同宽，不再左右内收');
  // 两块连成一块：总结条显示时输入卡上沿拉直，靠圆角衔接，不再画分割线。
  assert.match(view, /private fun setComposerTopSquare\(/, '要有拉直输入卡上沿的入口');
  assert.match(view, /setComposerTopSquare\(true\)/, '总结条常驻，输入卡上沿一直拉直');
  // 常驻后不再有「藏起来」这条路径：任何一处把它设 GONE，输入框上方就会跳高度。
  assert.doesNotMatch(view, /summaryStrip\.visibility = View\.GONE/, '总结条任何时候都不隐藏');
  assert.match(view, /private fun renderSummarySkeleton\(/, '换会话先用骨架占位');
  assert.match(view, /总结条与输入卡的分界线/, '两块之间要有一条整宽 1dp 分界线');
});
