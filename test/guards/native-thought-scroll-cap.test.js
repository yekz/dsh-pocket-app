// 思考明细限高滚动守卫：思考区最多占会话显示区的一半，超出部分区内滚动。
// 本仓无 JVM，Kotlin 行为靠 MuMu 真机验证；这里钉住「结构不被改回去」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative, nativeFiles } from '../helpers/native-source.js';

const view = nativeSource();

/** 按签名找函数体，用花括号配对截取，避免依赖缩进。 */
function bodyOf(signature, source = view) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数或分支：' + signature);
  const open = source.indexOf('{', start + signature.length);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error('没有闭合：' + signature);
}

test('原生侧有独立的思考限高滚动容器', () => {
  assert.ok(nativeFiles().includes('ThoughtScrollView.kt'), '新增 ThoughtScrollView.kt');
  const src = readNative('ThoughtScrollView.kt');
  assert.match(src, /internal class ThoughtScrollView\(/, '容器是原生内部控件');
  assert.match(src, /: ScrollView\(context\)/, '继承框架 ScrollView，不引第三方控件');
  assert.match(src, /override fun onMeasure\(/, '限高在测量阶段生效');
});

test('限高取会话显示区的一半，短内容不被撑高', () => {
  const src = readNative('ThoughtScrollView.kt');
  const measure = bodyOf('override fun onMeasure(', src);
  assert.match(measure, /viewportHeight\(\)\s*\/\s*2/, '上限是传入视口高度的一半');
  assert.match(measure, /MeasureSpec\.AT_MOST/, '父级给上限时限高，不把短内容撑满');
  assert.match(measure, /MeasureSpec\.UNSPECIFIED/, '外层 ScrollView 用 UNSPECIFIED 测子孙，也要接住');
  assert.match(measure, /limit\s*<=\s*0\s*->\s*heightMeasureSpec/, '视口还没测量出来时不能把内容压成 0 高');
});

test('区内滚动到边界才把手势交还外层消息流', () => {
  const src = readNative('ThoughtScrollView.kt');
  assert.match(src, /canScrollVertically\(1\)/, '向下还有内容才吃掉上滑');
  assert.match(src, /canScrollVertically\(-1\)/, '向上还有内容才吃掉下滑');
  assert.match(src, /requestDisallowInterceptTouchEvent\(true\)/, '可滚时阻止外层抢手势');
  assert.match(src, /requestDisallowInterceptTouchEvent\(false\)/, '到边界交还外层');
  assert.match(src, /ACTION_UP|ACTION_CANCEL/, '抬手释放拦截');
});

test('自己的跟底滚动不关闭跟随，且等正文布局完成后再滚', () => {
  const src = readNative('ThoughtScrollView.kt');
  const scroll = bodyOf('setOnScrollChangeListener', src);
  assert.match(scroll, /programmaticScroll/, '自己的滚动事件不参与跟随判定');
  const follow = bodyOf('fun followBottom(', src);
  assert.match(follow, /post\s*\{[\s\S]*post\s*\{/, '跟底排两帧，避开重建中间帧');
  assert.match(follow, /programmaticScroll\s*=\s*true/, '跟底前打标记');
  assert.match(follow, /programmaticScroll\s*=\s*false/, '跟底后解除标记');
});

test('流式思考在区内跟随到底，用户上翻后暂停跟随', () => {
  const src = readNative('ThoughtScrollView.kt');
  assert.match(src, /var follow/, '区内跟随状态存在');
  assert.match(src, /setOnScrollChangeListener/, '按区内滚动位置更新跟随');
  assert.match(src, /fun followBottom\(/, '对外只暴露跟底动作');
  const flush = bodyOf('private fun flushLiveTurn()');
  assert.match(flush, /thoughtScroller\?\.followBottom\(\)/, '每帧思考落盘后区内跟底');
});

test('实时思考正文挂在限高容器里，renderer 仍拿到原 LinearLayout', () => {
  const body = bodyOf('private fun ensureThought(');
  assert.match(body, /ThoughtScrollView\(activity\)/, '实时思考用限高容器');
  assert.match(body, /scroller\.addView\(body/, '正文 LinearLayout 是容器的唯一子 View');
  assert.match(body, /row\.detail\.addView\(scroller/, '容器挂在行的明细区');
  assert.match(body, /row\.bodyContainer = body/, 'renderThought 的输入仍是正文容器');
});

test('历史思考同样限高，展开后不把整段消息顶走', () => {
  const branch = bodyOf('"thought" ->');
  assert.match(branch, /ThoughtScrollView\(activity\)/, '历史思考也走限高容器');
  assert.match(branch, /Markdown\.renderInto\(/, '渲染入口不变');
  assert.match(branch, /row\.bodyContainer = body/, '历史行保留正文容器引用');
});
