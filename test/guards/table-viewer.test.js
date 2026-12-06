// 表格全屏查看器守卫：折行渲染 + 全屏页三操作 + 手势禁用。
//
// 修复后默认折行（weight 列），表格上方两个操作，全屏页可复制/导出 CSV/关闭，
// 且全屏页打开时左右抽屉手势必须让位。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const NATIVE = resolve(ROOT, 'app/src-tauri/android/native');
const read = (name) => readFileSync(resolve(NATIVE, name), 'utf8');
const MD = read('Markdown.kt');
const SHELL = read('NativeShell.kt');
const ACTIONS = read('ShellActions.kt');
const CHAT = read('NativeChatView.kt');
const PATCH = readFileSync(resolve(ROOT, 'tools/patch-android-gradle.mjs'), 'utf8');
const VIEWER_PATH = resolve(NATIVE, 'TableViewerView.kt');

test('表格折行态按内容长度分配列宽，不用 120dp 封顶也不等宽平分', () => {
  const at = MD.indexOf('private fun buildTable(');
  assert.ok(at !== -1, 'Markdown.kt 必须有 buildTable()');
  const body = MD.slice(at, at + 3200);
  assert.ok(!body.includes('dp(context, 120f)'), '不应再用 120dp maxWidth 封顶，那会把长词折成竖条');
  assert.ok(/columnWeight|weightOf|contentWeight|colWeight/.test(body),
    '折行态列宽必须按内容长度算权重，短列不能和长列一样宽');
  assert.ok(/coerceIn/.test(body), '列宽权重必须有上下限，防止一列独占或窄到读不出');
});

test('表格上方有全屏查看与自动折行两个操作', () => {
  assert.ok(MD.includes('全屏查看'), '表格必须有「全屏查看」入口');
  assert.ok(MD.includes('自动折行'), '表格必须有「自动折行」开关');
  assert.ok(/onFullscreen/.test(MD), 'buildTable 必须接全屏回调，把 rows 交给壳');
});

test('自动折行按钮必须可点并切换列宽模式', () => {
  const at = MD.indexOf('private fun buildTable(');
  const body = MD.slice(at, at + 4200);
  const wrapAt = body.indexOf('自动折行');
  assert.ok(wrapAt !== -1, 'buildTable 必须有「自动折行」按钮');
  const tail = body.slice(wrapAt);
  assert.ok(/setOnClickListener/.test(tail), '自动折行按钮必须挂 setOnClickListener，不能只是静态标签');
  assert.ok(/横向滚动|wrapContent|horizontal|scroll/i.test(tail),
    '点击后必须切换列宽/滚动模式，不是空操作');
});

test('自动折行切换不销毁 TableLayout，只改列宽参数并重新布局', () => {
  const at = MD.indexOf('private fun buildTable(');
  const body = MD.slice(at, at + 7000);
  assert.ok(!/removeViewAt\s*\(/.test(body),
    '切换时不能从父容器移除表格：移除后若视图已被重绘，indexOfChild 返回 -1 会使重建中断、表格消失');
  assert.ok(!/var\s+tableHost/.test(body),
    '不应保留可变 tableHost 引用；必须只建一次表格视图，避免引用失效');
  assert.ok(/requestLayout\s*\(/.test(body),
    '切换列宽后必须 requestLayout，否则 TableLayout 不会重新测量');
  assert.ok(/LayoutParams\.WRAP_CONTENT/.test(body),
    '横滑态表格必须显式 WRAP_CONTENT 高度；WRAP_CONTENT 父容器下 MATCH_PARENT 会量成 0');
});

test('横向滚动态每列必须有正宽度，不能 width=0 且 weight=0', () => {
  const at = MD.indexOf('private fun buildTable(');
  const body = MD.slice(at, at + 7000);
  const clickAt = body.indexOf('wrapBtn.setOnClickListener');
  assert.ok(clickAt !== -1, '必须找到切换点击处理器');
  const click = body.slice(clickAt);
  // 横滑态分支：width 必须是 WRAP_CONTENT、weight 归零。两者要成对出现，
  // 否则 width=0 + weight=0 会把表格塌成一条竖线（真机已复现）。
  const scrollBranch = click.match(/else\s*\{[^}]*width[^}]*weight[^}]*\}/s);
  assert.ok(scrollBranch, '必须有独立的横滑态分支');
  assert.ok(/params\.width\s*=\s*TableRow\.LayoutParams\.WRAP_CONTENT/.test(scrollBranch[0]),
    '横滑态必须把宽度设为 WRAP_CONTENT，让每列按内容自然铺开');
  assert.ok(/params\.weight\s*=\s*0f/.test(scrollBranch[0]),
    '横滑态 weight 必须归零，才按内容宽度而非权重分配');
});

test('横滑表格必须在 ACTION_DOWN 报 lockSwipe，避免触发左右抽屉', () => {
  const at = MD.indexOf('private fun buildTable(');
  const body = MD.slice(at, at + 7000);
  assert.ok(/onLockSwipe/.test(body),
    'buildTable 必须接 onLockSwipe 回调，由调用方传入 shell.lockSwipe');
  assert.ok(/setOnTouchListener/.test(body) && /ACTION_DOWN/.test(body),
    'tableHost 必须在 ACTION_DOWN 时挂 OnTouchListener 报锁');
  assert.ok(/onLockSwipe\?\.invoke\(true\)/.test(body),
    'ACTION_DOWN 时必须调用 onLockSwipe(true)，否则横滑表格会同时拉出抽屉');
  const renderer = read('ChatTurnRenderer.kt');
  assert.ok(/onLockSwipe/.test(renderer),
    '会话正文渲染必须把 lockSwipe 接到 buildTable：表格在会话里，用户横滑的就是它');
  const chat = read('NativeChatView.kt');
  assert.ok(/onLockSwipe/.test(chat),
    'NativeChatView 的历史正文渲染也必须接 lockSwipe');
});

test('实时正文与历史正文两条路径都要给表格挂全屏入口', () => {
  const renderer = read('ChatTurnRenderer.kt');
  const renderAt = renderer.indexOf('fun renderAnswer(');
  assert.ok(renderAt !== -1, '必须有 renderAnswer');
  const body = renderer.slice(renderAt, renderAt + 400);
  assert.ok(/onFullscreen/.test(body),
    '实时正文渲染必须传 onFullscreen，否则进行中的表格没有按钮，用户点了没反应');
  const chatAt = CHAT.indexOf('onFullscreen = { rows -> shell.showTableViewer(rows) }');
  assert.ok(chatAt !== -1, '历史正文渲染也必须传 onFullscreen');
});

test('全屏表格查看器存在，顶栏三操作齐全', () => {
  assert.ok(existsSync(VIEWER_PATH), '必须有 TableViewerView.kt 全屏页');
  const v = readFileSync(VIEWER_PATH, 'utf8');
  for (const label of ['复制', '导出 CSV', '关闭']) {
    assert.ok(v.includes(label), '全屏页顶栏必须有「' + label + '」');
  }
  assert.ok(v.includes('ClipboardManager') && v.includes('setPrimaryClip'), '复制须写剪贴板');
  assert.ok(/MediaStore\.Downloads|Downloads\.Content\.COLUMN/.test(v), 'CSV 须经 MediaStore 写系统下载目录');
  assert.ok(/\\t/.test(v), '复制内容须用 TSV 分隔，便于粘进 Excel');
});

test('壳接线：打开、关闭、右滑返回都认识表格查看器', () => {
  assert.ok(/fun showTableViewer/.test(SHELL), 'NativeShell 必须有 showTableViewer');
  assert.ok(/fun closeTableViewer/.test(SHELL), 'NativeShell 必须有 closeTableViewer');
  const at = SHELL.indexOf('fun swipeBackPageOpen()');
  assert.ok(at !== -1, '必须有 swipeBackPageOpen');
  assert.ok(SHELL.slice(at, at + 160).includes('tableViewer'), '表格查看器打开时右滑须先收页，不是开抽屉');
  assert.ok(/fun showTableViewer/.test(ACTIONS), 'ShellActions 接口必须声明 showTableViewer');
  assert.ok(/onFullscreen/.test(CHAT), 'NativeChatView 渲染表格时必须把全屏回调接到壳');
});

test('全屏页打开时左右抽屉手势禁用', () => {
  // MainActivity 由 patch-android-gradle.mjs 整文件生成，改这里才生效。
  assert.ok(/overlayPageOpen\(\)/.test(PATCH), 'MainActivity 须有 overlayPageOpen 判据');
  const dispatchAt = PATCH.indexOf('override fun dispatchTouchEvent(ev: MotionEvent)');
  const touch = PATCH.slice(dispatchAt, dispatchAt + 3200);
  const noTakeAt = touch.indexOf('if (!swipeTook)');
  assert.ok(noTakeAt !== -1, 'dispatchTouchEvent 须有抽屉接管分支');
  assert.ok(touch.slice(noTakeAt).includes('overlayPageOpen()'),
    '全屏页打开时须在抽屉接管分支里跳过抽屉手势');
  assert.ok(/edgeStrip\?\.visibility[\s\S]{0,80}overlayPageOpen/.test(PATCH), '全屏页打开时左缘接管条须让位');
  // 全屏页禁抽屉必须在右滑返回判定之后，否则右滑收页会被这道拦截吃掉。
  const backAt = touch.indexOf('swipeBackPageOpen()');
  const overlayAt = touch.indexOf('overlayPageOpen()', noTakeAt);
  assert.ok(backAt !== -1 && overlayAt !== -1 && backAt < overlayAt,
    '右滑收页判定必须排在全屏页禁抽屉之前，否则全屏页右滑关不掉');
});

test('文档同步：设计枚举写明折行与全屏入口', () => {
  const spec = readFileSync(resolve(ROOT, 'design/app-design/enum-marks.md'), 'utf8');
  assert.ok(/自动折行|全屏查看/.test(spec), 'enum-marks.md 须写新表格行为');
});
