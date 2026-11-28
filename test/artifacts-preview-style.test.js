'use strict';
/**
 * 查看器外观落地的行为用例：这些属性原在预览 HTML 的 CSS 里，
 * 现在由原生 CodeViewerView 的布局与 Theme 调色板承载。断言只看源码结构，
 * 不碰鉴权与端点。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readNative } from './helpers/native-source.js';

const view = readNative('CodeViewerView.kt');
const shell = readNative('NativeShell.kt');

const initBody = () => view.slice(view.indexOf('init {'), view.indexOf('private var insetTop'));
const loadBody = () => view.slice(view.indexOf('fun load('), view.indexOf('private fun renderPreview('));

test('有 diff 时切换按钮在顶栏内，不再单独占一行', () => {
  const init = initBody();
  const bar = init.slice(init.indexOf('val bar = LinearLayout'), init.indexOf('root.addView(bar'));
  assert.match(bar, /tab\("预览"\)/, '顶栏里有预览按钮');
  assert.match(bar, /tab\("diff"\)/, '顶栏里有 diff 按钮');
  assert.match(bar, /bar\.addView\(segmented/, '分段控件挂在顶栏里');
  assert.doesNotMatch(view, /pv-mode/, '不再渲染独立的模式栏');
});

test('切换按钮文案用「预览 / diff」，与设计稿一致', () => {
  assert.match(view, /tab\("预览"\)/, '按钮写「预览」');
  assert.match(view, /tab\("diff"\)/, '按钮写「diff」');
  assert.doesNotMatch(view, /看文件|看 diff/, '旧文案不再出现');
});

test('查看器颜色取主题调色板，深浅主题自动成立，不写死深色底', () => {
  const init = initBody();
  assert.match(view, /Theme\.palette\(activity\)/, '颜色从主题取');
  assert.match(init, /setBackgroundColor\(palette\.surface\)/, '底色用调色板语义色');
  assert.match(init, /Theme\.rounded\(palette\.surface2/, '顶栏底色跟随主题');
  assert.doesNotMatch(view, /#191919|Color\.WHITE|Color\.BLACK/, '不能写死颜色，否则深色模式白底白字');
});

test('代码视图按内容行数生成副标题，行数不写死', () => {
  const body = loadBody();
  assert.match(body, /text\.lineSequence\(\)\.count\(\)/, '行数按内容实时统计，不能写死');
  assert.match(body, /subtitleView\.text = languageOf\(name\) \+ " · " \+ lines \+ " 行 · UTF-8"/,
    '副标题展示语言、行数与编码');
  assert.match(view, /JsonHighlight\.render|CodeHighlight\.render/, '正文复用原生高亮渲染');
});

test('副标题与标题用 TextView.text 写入，不拼 HTML', () => {
  const body = loadBody();
  assert.match(body, /titleView\.text = name/, '标题用 text 写入');
  assert.match(body, /subtitleView\.text =/, '副标题用 text 写入');
  assert.doesNotMatch(view, /Html\.fromHtml|loadData\(/, '不把文件名拼成 HTML 渲染');
});

test('无 WebView 返回按钮，返回交给顶栏返回键与系统返回键', () => {
  const init = initBody();
  assert.match(init, /contentDescription = "返回"/, '顶栏保留无障碍返回入口');
  assert.match(init, /setOnClickListener \{ onClose\(\) \}/, '顶栏返回能关掉查看器');
  assert.match(shell, /if \(codeViewer != null\)[\s\S]{0,120}closeCodeViewer\(\)/, '系统返回键先关查看器');
  assert.doesNotMatch(view, /pv-close|import android\.webkit\.WebView|loadUrl\(|loadData\(/, '查看器里不再有 WebView 与 HTML 返回按钮');
});

test('状态栏 inset 让出顶栏，不靠 CSS safe-top 双重避让', () => {
  const init = initBody();
  assert.match(init, /ViewCompat\.setOnApplyWindowInsetsListener\(this\)/, '原生层监听系统 inset');
  assert.match(init, /WindowInsetsCompat\.Type\.statusBars\(\)\)\.top/, '只取状态栏高度');
  assert.match(init, /it\.topMargin = top/, '让出的高度落到顶栏容器上');
  assert.match(init, /ViewCompat\.requestApplyInsets\(this\)/, '主动请求一次 inset，避免首帧被压住');
  assert.doesNotMatch(view, /safe-top|calc\(60px/, '不再由 HTML 再算一遍状态栏避让');
});
