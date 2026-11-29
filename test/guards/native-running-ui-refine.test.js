// 进行态四处收口（先红）：发送键方块、读秒呼吸点、时间线标题入口、
// 图片条去圆角，以及浮窗下滑收起（内容没到顶时先滚动）。
// Kotlin 行为靠模拟器实测；这里钉结构，不被后续改稿改回去。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const chat = readNative('NativeChatView.kt');
const top = readNative('TopBarView.kt');
const sheet = readNative('SheetContainer.kt');
const live = readNative('LivePanelView.kt');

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

test('进行中的发送键是中性圆角方块，不用旋转图标也不用主题色', () => {
  assert.doesNotMatch(chat, /stopIcon = Glyphs\.Spinner/, '停止态不再是转圈');
  assert.match(chat, /stopIcon = View\(activity\)\.apply \{[\s\S]{0,220}?background = Theme\.rounded\(palette\.ink2/,
    '方块用加号同档的 ink2 中性色，不抢主题色');
  assert.match(chat, /addView\(stopIcon, FrameLayout\.LayoutParams\(\s*Theme\.dp\(activity, \d+f\)/,
    '方块给固定边长，不留 wrap 被内容撑圆');
  // 在途 POST 的环仍保留：它说的是请求没回来，不是 Agent 在跑。
  assert.match(chat, /sendingIcon = Glyphs\.Spinner\(activity, palette\.ink2, 15f\)/, '在途环不动');
});

test('读秒前面有主题色呼吸点，顶栏绿点移除', () => {
  assert.match(chat, /summaryPulse = Glyphs\.Pulse\(activity, palette\.clay/, '呼吸点用主题色');
  assert.ok(chat.indexOf('addView(summaryPulse') < chat.indexOf('addView(summaryGoal'),
    '呼吸点在读秒之前');
  const update = bodyOf(chat, 'private fun updateSummaryElapsed(');
  assert.match(update, /summaryPulse\.visibility/, '呼吸点跟着读秒一起显隐');
  assert.match(update, /summaryPulse\.setRunning\(/, '读秒出现时呼吸动画一起开');
  assert.doesNotMatch(top, /livePulse/, '顶栏不再画绿点');
});

test('左列整块（含读秒与标题）都开任务浮窗', () => {
  const leftColumn = /val leftColumn = LinearLayout\(activity\)\.apply \{[\s\S]*?\n        \}/.exec(chat)?.[0] ?? '';
  assert.match(leftColumn, /setOnClickListener \{ toggleSummaryLivePanel\(\) \}/,
    '入口挂在左列容器上，读秒、标题与空白都算点击区');
});

test('输入框上方图片条去圆角：不画圆角底也不裁圆角轮廓', () => {
  const view = bodyOf(chat, 'private fun sessionThumbView(');
  assert.doesNotMatch(view, /Theme\.rounded/, '缩略图不再铺圆角底');
  assert.doesNotMatch(view, /setRoundRect/, '不再裁圆角轮廓');
  assert.doesNotMatch(view, /clipToOutline/, '不再按圆角裁剪');
});

test('浮窗支持下滑收起，内容没到顶先滚内层', () => {
  assert.match(sheet, /fun enableSwipeClose\(/, '共用外壳提供可选下滑收起');
  const fn = bodyOf(sheet, 'fun enableSwipeClose(');
  assert.match(fn, /ACTION_MOVE/, '按下拉位移判收起');
  assert.match(fn, /canScrollVertically\(-1\)/, '还能往上滚就把手势交回内层');
  assert.match(fn, /translationY/, '到顶后跟手位移外壳');
  assert.match(fn, /onClose\(\)/, '拉过阈值调用调用方收起');
  assert.match(live, /enableSwipeClose \{ shell\.closeLivePanel\(\) \}/, '只有任务浮窗开启');
});

test('进行中方块收小到 8dp 并用浅描边色，不抢视线', () => {
  assert.match(chat, /background = Theme\.rounded\(palette\.lineStrong/,
    '方块改用浅一档的线色，不再是深灰实块');
  assert.match(chat, /addView\(stopIcon, FrameLayout\.LayoutParams\(\s*Theme\.dp\(activity, 8f\), Theme\.dp\(activity, 8f\)/,
    '方块边长收到 8dp');
});
