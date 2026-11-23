// 原生聊天页回到底部按钮：在底部时自动跟随，上滑暂停跟随并露出按钮，点按钮回底恢复。
// 本仓无 JVM，Kotlin 行为靠 MuMu 真机验证；这里钉住「状态机与接线不被改回去」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const chat = nativeSource();

/** 取一个 Kotlin 函数体：从签名行到下一个同缩进的右花括号。 */
const bodyOf = (signature) => {
  const start = chat.indexOf(signature);
  if (start < 0) return '';
  const end = chat.indexOf('\n  }', start);
  return end < 0 ? chat.slice(start) : chat.slice(start, end);
};

test('有跟随状态且默认在底部', () => {
  assert.match(chat, /private var stickToBottom = true/, '进会话默认跟随到底');
  assert.match(chat, /private lateinit var toBottomBtn: FrameLayout/, '按钮是成员，供状态切换显隐');
});

test('scrollDown 以跟随状态为门闸', () => {
  const body = bodyOf('private fun scrollDown()');
  assert.ok(body, '找到 scrollDown');
  assert.match(body, /if \(!stickToBottom\) return/, '用户上滑后新帧不再把视图拽回底部');
  assert.match(body, /fullScroll\(ScrollView\.FOCUS_DOWN\)/, '仍在底部时继续用整屏跳底');
});

test('滚动监听只在位置真变化时按底部容差切换跟随', () => {
  assert.match(chat, /scroll\.setOnScrollChangeListener/, '要监听滚动位置');
  assert.match(chat, /scrollY == oldScrollY/, '内容增长导致的滚动范围变化不算用户滑动');
  assert.match(chat, /measuredHeight - bottomSlopPx/, '到底判定带容差');
  assert.match(chat, /if \(atBottom\) setStick\(true\) else if \(scrollY < oldScrollY\) setStick\(false\)/,
    '滑到底恢复跟随；只有 scrollY 变小（用户上翻）才暂停，程序跳底不误判');
});

test('按钮浮在输入框上方，点击回底', () => {
  assert.match(chat, /addView\(toBottomBtn, FrameLayout\.LayoutParams\(/, '按钮挂在聊天页根容器，不占输入区布局');
  assert.match(chat, /Gravity\.BOTTOM or Gravity\.END/, '按钮悬浮在输入区上方、靠右');
  assert.match(chat, /composer\.addOnLayoutChangeListener/, '输入区高度变化时按钮跟着重定位');
  const jump = bodyOf('private fun jumpToBottom()');
  assert.ok(jump, '找到 jumpToBottom');
  assert.match(jump, /setStick\(true\)/, '点按钮恢复跟随');
  assert.match(jump, /scrollDown\(\)/, '点按钮立刻滚到底');
  assert.match(chat, /toBottomBtn\.setOnClickListener \{ jumpToBottom\(\) \}/, '按钮点击接到回底入口');
});

test('换会话与发消息都重置为跟随，按钮随状态显隐', () => {
  assert.match(bodyOf('private fun resetForSession()'), /setStick\(true\)/, '换会话清掉上一轮的暂停状态');
  assert.match(bodyOf('private fun send()'), /setStick\(true\)/, '发消息要看到自己发的那条');
  const setStick = bodyOf('private fun setStick(');
  assert.ok(setStick, '找到 setStick');
  assert.match(setStick, /stickToBottom =/, '状态单一写入口');
  assert.match(setStick, /toBottomBtn\.visibility/, '显隐只由状态决定');
});

test('实时思考只在有块语法时整段重渲染，平时追加新增片段', () => {
  // 渲染动作抽到 ChatTurnRenderer.renderThought，flushLiveTurn 只判定脏标记与游标。
  const render = bodyOf('fun renderThought(');
  assert.ok(render, '找到 renderThought');
  assert.match(chat, /var thoughtRenderedLen = 0/, '渲染游标挂在 Turn 上');
  assert.match(render, /full\.substring\(renderedLen\)/, '只取这一拍新增的字符');
  assert.match(render, /SpannableStringBuilder\(last\.text/, '在已有正文后追加');
  assert.match(render, /Markdown\.hasBlock\(full\)/, '块语法出现时才整段重渲染');
  assert.match(render, /thinking = true/, '整段重渲染与正文共用 renderInto');
});

test('跳底等一帧布局完成后再执行', () => {
  const body = bodyOf('private fun scrollDown()');
  assert.match(body, /scroll\.post \{[\s\S]{0,300}?scroll\.post \{[\s\S]{0,160}?scroll\.fullScroll/, 
    '二次 post 让新增内容先布局，避免正在思考被顶到输入区下面');
});

test('流帧落盘与点行展开的旧契约不回退', () => {
  const tick = bodyOf('private val flushTick = Runnable');
  assert.match(tick, /scrollDown\(\)/, '流帧路径仍保留自动跳底调用（由门闸决定执不执行）');
  const reveal = bodyOf('private fun revealRow(');
  assert.doesNotMatch(reveal, /fullScroll/, '点行展开仍只定位被点行');
});

test('step 边界不再重复 12dp 轮间距', () => {
  assert.match(chat, /newTurn\(step = true\)/, 'StepStart 要用 step 专用建轮');
  assert.match(chat, /if \(step\)/, '建轮时要按 step 区分边距');
});
