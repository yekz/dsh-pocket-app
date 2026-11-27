// 守卫：原生抽屉新增的两种列表手势不能被合并静默拆掉。
// 右滑归档横跨「长按武装 → 跟手位移 → 阈值调归档桥」，下拉刷新横跨
// 「ScrollView 顶部接管 → 反馈条 → 重拉会话」。单侧改掉各自都能过编译，
// 真机症状却是「长按右滑没反应」或「下拉什么都不发生」，故用源码断言钉住。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const drawer = () => read('app/src-tauri/android/native/DrawerView.kt');

/** 取 private fun 的完整函数体（到同缩进的 } 为止），避免固定字符窗口随注释漂移。 */
const body = (name, source) => {
  const at = source.indexOf(`private fun ${name}(`);
  assert.ok(at >= 0, `找不到 private fun ${name}`);
  const end = source.indexOf('\n  }', at);
  assert.ok(end > at, `${name} 没有找到函数体结尾`);
  return source.slice(at, end);
};

test('会话行按下即武装右滑，过阈值立刻退场，running 不参与', () => {
  const view = drawer();
  assert.match(view, /private var swipeRow: View\? = null/, '右滑不能依赖长按');
  assert.match(view, /private val archiving = HashSet<String>\(\)/, '要有乐观隐藏集合');
  // 长按仍只负责露图标；右滑在 DOWN 就武装，非 running 才给这个机会。
  assert.match(view, /setOnLongClickListener \{\s*\n\s*if \(!session\.running\)/);
  assert.match(view, /archiveIcon\.visibility = View\.VISIBLE/);
  assert.match(view, /swipeRow = if \(!session\.running\) v else null/);
  assert.match(view, /swipeRow === v/);
  assert.match(view, /dxRaw > dp\(SWIPE_SLOP_DP\)\.toFloat\(\) && dxRaw > kotlin\.math\.abs\(dyRaw\)/);
  assert.match(view, /v\.parent\?\.requestDisallowInterceptTouchEvent\(true\)/, '不让抽屉/ScrollView 同时接管手势');
  assert.match(view, /v\.translationX = swipeDx/);
  assert.match(view, /const val SWIPE_FIRE_DP = 24f/, '阈值要低到一次短滑就能触发');
  assert.match(view, /swipeDx >= dp\(SWIPE_FIRE_DP\)\.toFloat\(\)/, '位移过阈值才归档');
});

test('归档在后台做：行先摘除，桥后台调，失败回滚', () => {
  const view = drawer();
  const fire = view.slice(
    view.indexOf('archiving.add(session.id)'),
    view.indexOf('} else {', view.indexOf('archiving.add(session.id)')),
  );
  assert.match(fire, /\(v\.parent as\? ViewGroup\)\?\.removeView\(v\)/, '松手当帧就摘行，不等动画');
  assert.doesNotMatch(fire, /withEndAction/, '归档不能排在动画结束之后');
  assert.match(fire, /shell\.archiveSession\(serverId, session\.id\)/, '归档桥要在后台调');
  assert.match(fire, /hint\("已归档"\)/, '归档要有反馈，否则用户以为没生效');
  assert.match(fire, /postDelayed\(\{/, '要有失败回滚定时器');
  assert.match(fire, /if \(archiving\.remove\(session\.id\)\)/);
  assert.match(fire, /lastSnapshot\?\.let\(::render\)/, '回滚要重画列表');
  assert.match(fire, /hint\("归档未生效，会话已恢复"\)/);
  assert.match(view, /const val ARCHIVE_ROLLBACK_MS = 8000L/);
});

test('乐观隐藏贯穿重画：签名纳入 archiving，渲染过滤与清理都在', () => {
  const view = drawer();
  assert.match(view, /archiving\.retainAll\(present\)/, '快照里已消失的会话要清出隐藏集合');
  assert.match(view, /if \(snapshot\.servers\.isNotEmpty\(\)\) \{[\s\S]{0,400}archiving\.retainAll\(present\)/,
    '空快照是读取失败，不能清掉隐藏集合让会话复活');
  assert.match(view, /signature\(snapshot\) \+ "\|archiving=" \+ archiving\.sorted\(\)\.joinToString\(","\)/, '集合变化要触发重画');
  assert.match(view, /\(!it\.blank \|\| it\.id == shell\.currentSessionId\) && !archiving\.contains\(it\.id\)/, '重画时继续挡住乐观隐藏的行');
});

test('下拉提示条按安全区下移，不压状态栏', () => {
  const view = drawer();
  const insets = view.slice(view.indexOf('private fun applyInsets('), view.indexOf('private fun drawerWidth()'));
  assert.match(insets, /it\.topMargin = top \+ dp\(6f\)/, '提示条顶距要跟着状态栏 inset');
  assert.match(insets, /pullHeader\.layoutParams = it/, '改完要写回布局参数才生效');
  assert.doesNotMatch(insets, /pullHeader\.topMargin/, '别在 applyInsets 之外另写固定值');
});

test('右滑归档不吃掉轻点：点会话仍走 openSessionInMode，两条调用点不变', () => {
  const view = drawer();
  assert.equal(
    (view.match(/openSessionInMode\(serverId, session\.id\)/g) ?? []).length,
    2,
    '进行中区与会话列表各一处，右滑不能多出第三条导航',
  );
  assert.match(view, /shell\.closeDrawer\(\)\s*\n\s*shell\.openSessionInMode\(serverId, session\.id\)/);
  assert.match(view, /MotionEvent\.ACTION_DOWN[\s\S]{0,240}false/, 'DOWN 不能消费，长按与轻点照常触发');
});

test('下拉刷新：抽屉顶层接管整栏下拉，内容整体跟手', () => {
  const view = drawer();
  const intercept = view.slice(
    view.indexOf('override fun onInterceptTouchEvent('),
    view.indexOf('override fun dispatchTouchEvent('),
  );
  assert.match(intercept, /shell\.isDrawerOpen\(\) &&\s*dy > slop &&\s*dy > kotlin\.math\.abs\(dx\)/, '整栏下拉只认往下拽');
  assert.match(intercept, /scroll\.scrollY <= 0 && activeScroll\.scrollY <= 0/, '两块可滚区都在顶才接管');
  assert.match(intercept, /pulling = true/);
  assert.match(intercept, /return dragging \|\| pulling/, '横滑与下拉共用一层拦截');
  const dispatch = view.slice(view.indexOf('override fun dispatchTouchEvent('), view.indexOf('private fun settle('));
  assert.match(dispatch, /if \(pulling\) \{/, '下拉由抽屉自己跟手');
  assert.match(dispatch, /showPull\(pullDistance\)/);
  assert.match(dispatch, /finishPull\(finalDistance\)/);
  assert.match(view, /root\.translationY = distance/, '列表、进行中与底栏一起下移');
  assert.match(view, /^private class DrawerScrollView\(/m, '滚动容器不再自己认手势');
  assert.doesNotMatch(view, /^private class PullScrollView\(/m);
});

test('列表滚动不许掐断整栏下拉判定，只有右滑归档放行', () => {
  const view = drawer();
  assert.match(view, /override fun requestDisallowInterceptTouchEvent\(disallowIntercept: Boolean\)/);
  const gate = view.slice(
    view.indexOf('override fun requestDisallowInterceptTouchEvent('),
    view.indexOf('init {'),
  );
  assert.match(gate, /if \(disallowIntercept && !rowSwiping && !dragging\) return/, 'ScrollView 起滚会让父层收不到后续 MOVE');
  assert.match(view, /rowSwiping = true/, '右滑归档要先声明自己接管');
  assert.match(view, /rowSwiping = false/, '松手要归还拦截权');
});

test('下拉反馈条：下拉/松开两态文案跟着位移走，完成后写「已重新加载」', () => {
  const view = drawer();
  const pull = body('showPull', view);
  const release = body('startPullRefresh', view);
  assert.match(pull, /root\.translationY = distance/, '整条抽屉要跟手下移');
  assert.match(pull, /pullHeader\.visibility = View\.VISIBLE/);
  assert.match(pull, /"松开刷新会话"/);
  assert.match(pull, /"下拉刷新会话"/);
  assert.match(view, /root\.animate\(\)\.translationY\(0f\)/, '松手后整栏弹回');
  assert.match(view, /^  private fun hidePull\(\)/m, '松手复位要有独立入口');
  assert.match(release, /pullLabel\.text = "正在刷新…"/);
  assert.match(release, /spinRefresh\(\)/, '忙态转给下拉反馈图标');
  assert.match(release, /shell\.refreshSessions \{/, '真正重拉会话');
  assert.match(release, /pullLabel\.text = "已重新加载"/, '完成要有可见结论');
  assert.match(release, /pullBusy = false/);
  assert.doesNotMatch(release, /PluginCache\.clear\(\)/, '下拉是高频手势，不清插件缓存');
});

test('下拉与抽屉横滑互不抢：拦截方向与刷新链路都不变', () => {
  const view = drawer();
  const release = body('startPullRefresh', view);
  assert.match(view, /val wants = if \(shell\.isDrawerOpen\(\)\) dx < -slop else dx > slop/, '抽屉横滑判据保持原样');
  assert.doesNotMatch(view, /FootButton\(activity, clean,/, '底栏清理键已撤掉');
  assert.match(release, /shell\.refreshSessions \{/, '下拉仍真正重拉会话');
});
