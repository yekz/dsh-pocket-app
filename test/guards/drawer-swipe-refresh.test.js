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

test('会话行长按武装后右滑跟手，过阈值才归档，running 不参与', () => {
  const view = drawer();
  assert.match(view, /private var armedRow: View\? = null/, '要有唯一的武装行');
  // 长按先露图标再武装；非 running 才给这个机会（宿主拒绝归档活动会话）。
  assert.match(view, /setOnLongClickListener \{\s*\n\s*if \(!session\.running\)/);
  assert.match(view, /armedRow = row/);
  assert.match(view, /archiveIcon\.visibility = View\.VISIBLE/);
  // RIGHT 滑：认武装行、横向占优、跟手写 translationX。
  assert.match(view, /armedRow === v && !session\.running/);
  assert.match(view, /dxRaw > dp\(SWIPE_SLOP_DP\)\.toFloat\(\) && dxRaw > kotlin\.math\.abs\(dyRaw\)/);
  assert.match(view, /v\.parent\?\.requestDisallowInterceptTouchEvent\(true\)/, '不让抽屉/ScrollView 同时接管手势');
  assert.match(view, /v\.translationX = swipeDx/);
  assert.match(view, /swipeDx >= dp\(SWIPE_FIRE_DP\)\.toFloat\(\)/, '位移过阈值才归档');
  assert.match(view, /withEndAction \{\s*\n\s*v\.translationX = 0f\s*\n\s*shell\.archiveSession\(serverId, session\.id\)/);
  assert.match(view, /hint\("已归档"\)/, '归档要有反馈，否则用户以为没生效');
});

test('右滑归档不吃掉轻点：点会话仍走 openSessionInMode，两条调用点不变', () => {
  const view = drawer();
  assert.equal(
    (view.match(/openSessionInMode\(serverId, session\.id\)/g) ?? []).length,
    2,
    '进行中区与会话列表各一处，右滑不能多出第三条导航',
  );
  assert.match(view, /shell\.closeDrawer\(\)\s*\n\s*shell\.openSessionInMode\(serverId, session\.id\)/);
  assert.match(view, /MotionEvent\.ACTION_DOWN[\s\S]{0,200}false/, 'DOWN 不能消费，长按照常触发');
});

test('下拉刷新：顶部下拉由独立 ScrollView 接管，位移与阈值交给抽屉', () => {
  const view = drawer();
  assert.match(view, /^private class PullScrollView\(/m, '下拉手势要有具名的顶层 ScrollView');
  assert.match(view, /onPull: \(Float\) -> Unit/);
  assert.match(view, /onRelease: \(Float\) -> Unit/);
  assert.match(view, /scrollY <= 0 && dy > slop && dy > kotlin\.math\.abs\(dx\)/, '只在顶部、纵向占优时接管');
  assert.match(view, /distance = \(\(dy - slop\) \* PULL_RATIO\)\.coerceIn\(0f, maxPullPx\)/, '阻尼后位移要限幅');
  assert.match(view, /const val PULL_FIRE_DP = 56f/);
  assert.match(view, /distance >= dp\(PULL_FIRE_DP\)\.toFloat\(\)\) startPullRefresh\(\)/);
});

test('下拉反馈条：下拉/松开两态文案跟着位移走，完成后写「已重新加载」', () => {
  const view = drawer();
  const pull = body('showPull', view);
  const release = body('startPullRefresh', view);
  assert.match(pull, /list\.translationY = distance/, '列表要跟手下移');
  assert.match(pull, /pullHeader\.visibility = View\.VISIBLE/);
  assert.match(pull, /"松开刷新会话"/);
  assert.match(pull, /"下拉刷新会话"/);
  assert.match(view, /^  private fun hidePull\(\)/m, '松手复位要有独立入口');
  assert.match(release, /pullLabel\.text = "正在刷新…"/);
  assert.match(release, /spinRefresh\(\)/, '底栏刷新图标同一套忙态');
  assert.match(release, /shell\.refreshSessions \{/, '真正重拉会话');
  assert.match(release, /pullLabel\.text = "已重新加载"/, '完成要有可见结论');
  assert.match(release, /pullBusy = false/);
  assert.doesNotMatch(release, /PluginCache\.clear\(\)/, '下拉是高频手势，不清插件缓存（底栏刷新键才清）');
});

test('下拉与抽屉横滑互不抢：原有拦截方向和底栏刷新行为都不变', () => {
  const view = drawer();
  assert.match(view, /val wants = if \(shell\.isDrawerOpen\(\)\) dx < -slop else dx > slop/, '抽屉横滑判据保持原样');
  assert.match(view, /FootButton\(activity, refresh, "刷新会话并清插件缓存"\)/);
  assert.match(view, /shell\.refreshSessions \{ stopRefresh\(\) \}/, '底栏刷新守卫不能被下拉路径改写');
});
