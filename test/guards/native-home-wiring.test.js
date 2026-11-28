// 原生首屏守卫：空态与「继续上次」两态必须由 Kotlin View 画，且冷启动默认显示。
// 起因：原生模式已经强制开，但无会话时屏幕上仍是 WebView 本地页的空态，
// 用户看到的是网页版那一屏，不是原生页。这个守卫钉住原生页与它的接线。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');
const shell = read('app/src-tauri/android/native/NativeShell.kt');
const home = read('app/src-tauri/android/native/NativeHomeView.kt');

test('原生首屏是独立的 Kotlin View，只用框架控件', () => {
  assert.ok(home.length > 0, 'app/src-tauri/android/native/ 里必须有 NativeHomeView.kt');
  assert.match(home, /class NativeHomeView/, '要有 NativeHomeView 类');
  const stripped = home.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const banned of ['RecyclerView', 'ConstraintLayout', 'com.google.android.material', 'AlertDialog']) {
    assert.ok(!stripped.includes(banned), `原生首屏不要用 ${banned}`);
  }
});

test('原生首屏两态文案与插画都在 Kotlin 里，不靠 WebView 兜底', () => {
  assert.match(home, /还没有打开的会话/, '空态标题');
  assert.doesNotMatch(home, /从工作区挑一台电脑，或继续上次的会话。/, '空态不再画第二行说明');
  assert.match(home, /继续上次/, '有上次会话态的分区标题');
  assert.doesNotMatch(home, /接着上次的会话/, '有上次会话态不再显示冗余标题');
  assert.doesNotMatch(home, /点开就回到你上次看的位置/, '有上次会话态不再显示冗余说明');
  assert.match(home, /继续会话/, '续会话按钮');
  assert.doesNotMatch(home, /从屏幕左缘右滑/, '手势说明行已去掉');
  assert.match(home, /override fun onDraw/, '空态插画用自绘，不引入图片资源');
  assert.doesNotMatch(home, /drawText\("d"\)/, '插画里不再画 d 徽章');
  assert.doesNotMatch(home, /RectF\(w \* 0\.62f/, '插画里不再画徽章方框');
});

test('空态插画以中轴左右对称，不偏左', () => {
  const art = home.slice(home.indexOf('override fun onDraw('), home.indexOf('override fun onDraw(') + 1400);
  assert.doesNotMatch(art, /RectF\(w \* 0\.06f, h \* 0\.08f, w \* 0\.94f, h \* 0\.82f\)/, '终端框背后不画方块');
  assert.match(art, /RectF\(w \* 0\.14f, h \* 0\.18f, w \* 0\.86f, h \* 0\.70f\)/, '内屏中心在 0.5w');
  assert.match(art, /canvas\.drawLine\(w \* 0\.42f, h \* 0\.80f, w \* 0\.58f/, '底托左右对称');
});

test('原生首屏的按钮接到壳动作与原生表单，不再走藏起来的 WebView', () => {
  assert.match(home, /shell\.openDrawer\(\)/, '选择电脑 / 别的电脑都要开抽屉');
  assert.match(home, /AddServerDialog\(activity, shell\)\.show\(\)/, '添加电脑开原生表单');
  assert.doesNotMatch(home, /shell\.scanAdd\(\)/, '添加电脑不能再走藏起来的本地页');
  assert.match(home, /shell\.openSessionInMode\(/, '继续会话走会话入口');
  assert.match(home, /last:/, '渲染要收最近一条会话');
  assert.match(home, /server:/, '渲染要收机器名，避免会话卡片只有 id');
});

test('地址簿有电脑时空态不再给「添加电脑」', () => {
  const fn = home.slice(home.indexOf('fun render('), home.indexOf('fun render(') + 500);
  assert.match(fn, /addButton\.visibility/, '渲染要按地址簿决定按钮显隐');
  assert.match(fn, /shell\.servers\(\)\.isEmpty\(\)/, '只有一台电脑都没有时才显示');
});

test('原生表单的扫码按钮给出明确提示，不再是死键', () => {
  const dialog = read('app/src-tauri/android/native/AddServerDialog.kt');
  const fn = dialog.slice(dialog.indexOf('private fun scan()'), dialog.indexOf('private fun scan()') + 300);
  assert.match(fn, /shell\.flash\(/, '点下去要有可见反馈');
  assert.doesNotMatch(fn, /shell\.scanAdd\(\)/, '不再把请求丢给藏起来的 WebView');
});

test('首屏内容在可用高度内上下居中，内容超高仍可滚动', () => {
  assert.match(home, /isFillViewport\s*=\s*true/, 'ScrollView 要先填满视口，内容不足时才有居中空间');
  const inner = home.slice(home.indexOf('val inner = LinearLayout'), home.indexOf('scroller.addView(inner'));
  assert.match(inner, /gravity = Gravity\.CENTER/, '内部容器要把内容整体居中');
  assert.match(
    inner,
    /LinearLayout\.LayoutParams\([\s\S]{0,120}MATCH_PARENT[\s\S]{0,60}MATCH_PARENT/,
    '内部容器高度要填满视口，gravity 才能纵向生效',
  );
  assert.doesNotMatch(
    home,
    /scroller\.addView\(inner,[\s\S]{0,120}WRAP_CONTENT/,
    '挂载时不要再传 WRAP_CONTENT 覆盖填满视口的参数',
  );
});

test('原生壳挂载首屏，并让它在原生模式无聊天页时挡住 WebView', () => {
  assert.match(shell, /private var homeView: NativeHomeView\?/, '壳要持有首屏');
  assert.match(shell, /homeView = NativeHomeView\(/, 'mount 里要建首屏');
  assert.match(shell, /fun syncHome\(/, '要有统一的首屏显隐入口');
  const fn = shell.slice(shell.indexOf('private fun syncHome('), shell.indexOf('private fun syncHome(') + 1200);
  assert.match(fn, /bootstrap\.viewMode == "native"/, '只在原生模式显示');
  assert.match(fn, /chatView\?\.open != true/, '聊天页开着时让位');
  assert.match(fn, /View\.INVISIBLE/, '显示首屏时藏掉底下的 WebView 本地页');
  assert.match(fn, /homeView\?\.render\(/, '把最近一条会话交给首屏画两态');
});

test('首页退场时把 WebView 放回来，原生聊天页开着时不动它', () => {
  const start = shell.indexOf('private fun syncHome(');
  const fn = shell.slice(start, shell.indexOf('\n  }', start));
  const hide = fn.slice(fn.indexOf('if (!show)'), fn.indexOf('homeView?.render('));
  assert.match(hide, /home\.visibility = View\.GONE/, '首页退场先收起自己');
  assert.match(hide, /chatView\?\.open != true/, '只有原生聊天没开时才还原 WebView');
  assert.match(hide, /currentWebView\(\)\?\.visibility = View\.VISIBLE/, '首页退场要还原 WebView，否则网页模式正文空屏');
});

test('冷启动与切模式都要同步首屏，返回退出聊天页要回到首屏', () => {
  const all = nativeSource();
  const count = (all.match(/syncHome\(\)/g) || []).length;
  assert.ok(count >= 6, `冷启动、快照、开会话、切模式、返回与抽屉联动都要同步首屏，实际 ${count} 处`);
  assert.match(shell, /syncHome\(\)[\s\S]{0,80}\n  \}/, '至少有一处调用紧接在状态更新之后');
});

test('首屏可见时顶栏不显示已关会话的标题', () => {
  const fn = shell.slice(shell.indexOf('private fun renderTopBar('), shell.indexOf('private fun renderTopBar(') + 700);
  assert.match(fn, /chatView\?\.open == true/, '只有聊天页开着才把会话标题交给顶栏');
  assert.match(fn, /sessionTitle\(\)/, '聊天页开着仍显示会话标题');
  assert.match(fn, /null/, '首屏态传空标题，让顶栏退回机器名');
});

test('首屏可见时实时轮询直接返回，不把上一会话读数带过来', () => {
  const fn = shell.slice(shell.indexOf('fun refreshLive()'), shell.indexOf('fun refreshLive()') + 700);
  assert.match(fn, /homeView\?\.visibility == View\.VISIBLE/, '实时计数轮询要认首屏状态');
  assert.match(fn, /if \(homeView\?\.visibility == View\.VISIBLE\) \{\s*return/, '首屏可见直接返回');
  assert.doesNotMatch(fn, /renderLive\(/, '底栏已移除，不再清底栏胶囊');
});

test('首屏跟着抽屉平移，不留在原地露出半屏白', () => {
  const fn = shell.slice(shell.indexOf('private fun applyShift('), shell.indexOf('private fun applyShift(') + 1600);
  assert.match(fn, /homeView/, 'applyShift 要把首屏一起平移');
});
