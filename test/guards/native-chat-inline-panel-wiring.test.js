// 接线守卫：NativeInlinePanel 必须真的接进 NativeChatView 的四个入口。
// 组件自身契约见 native-chat-inline-panel.test.js；这里只钉接线，不重复组件细节。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');
const view = nativeSource();
const panel = read('app/src-tauri/android/native/NativeInlinePanel.kt');
const ok = (re, src, msg) => assert.ok(re.test(src), msg);
const no = (re, src, msg) => assert.ok(!re.test(src), msg);
const bodyOf = (src, sig) => {
  const s = src.indexOf(sig);
  if (s < 0) return '';
  const e = src.indexOf('\n  }', s);
  return e < 0 ? src.slice(s) : src.slice(s, e);
};

test('聊天页持有 NativeInlinePanel 实例', () => {
  ok(/private val inlinePanel = NativeInlinePanel\(activity, palette\)/, view, '必须实例化内联面板');
});

test('组件挂到能容两个子 View 的 FrameLayout，并减去挂载点自身屏幕偏移', () => {
  ok(/while \(parent != null && \(parent !is FrameLayout \|\| parent is ScrollView\)\) parent = parent\.parent/, panel, '跳过 ScrollView，向上找真正的 FrameLayout');
  ok(/refTopPx - mountTopPx - panelHeight - gapPx/, panel, 'topMargin 必须相对挂载点计算');
  ok(/fun updateGroups\(/, panel, '必须有 updateGroups 保住搜索框焦点');
  ok(/FrameLayout\.LayoutParams\(width, 0\)|params\.height/, panel, '面板用固定高度，不靠加权 ScrollView 的 WRAP_CONTENT 漂移');
});

test('面板按完整项定高，指令组后到也要重算', () => {
  ok(/private fun layoutSheet\(\)/, panel, '定高只有 layoutSheet 一处，show 与 updateGroups 共用');
  ok(/layoutSheet\(\)/, bodyOf(panel, 'fun updateGroups('), '内容变化后必须重算高度，否则最后一项被切一半');
  ok(/MAX_VISIBLE_ITEMS/, panel, '视口项数要有上限，面板不占满屏');
  ok(/isVerticalScrollBarEnabled = overflow/, panel, '超出视口才给滚动条，短面板不多一根孤条');
  ok(/chrome \+ listH \+ h \+ head > available/, panel, '累积高度超可用空间就停在上一项，不许落半行');
});

test('滚动容器保留边缘反馈', () => {
  const sheet = read('app/src-tauri/android/native/SheetContainer.kt');
  no(/OVER_SCROLL_NEVER/, sheet, '越过边界要被看见，不能把 overscroll 关死');
});

test('模式 chip 是纯文字，可点开模式浮窗', () => {
  const bar = view.slice(view.indexOf('val bar = LinearLayout(activity)'), view.indexOf('bar.addView(View(activity)'));
  ok(/modeChip = Theme\.text\(/, bar, '模式 chip 用纯 TextView');
  no(/text\s*=\s*"PTC"/, bar, '模式文案不许写死 PTC');
  ok(/setOnClickListener \{ if \(sessionCanChangeMode\) openModeSheet\(\) \}/, bar, '只有新会话点模式 chip 才打开浮窗');
});

test('模型面板分组 + 搜索 + 过滤后只更新列表', () => {
  // 面板配置在 showModelPanel（缓存命中/刷新两条路径共用）
  const p = bodyOf(view, 'private fun showModelPanel(');
  ok(/NativeInlinePanel\.PanelConfig/, p, '走内联面板配置');
  ok(/searchHint = "搜索模型"/, p, '要有搜索框');
  ok(/onQueryChanged = /, p, '搜索变化回调');
  const g = bodyOf(view, 'private fun buildModelGroups(');
  ok(/NativeInlinePanel\.Group\(/, g, '按 provider 分组');
  ok(/picked =/, g, '当前模型要勾选');
  const m = bodyOf(view, 'private fun openModelSheet(');
  ok(/inlinePanel\.updateGroups\(/, m, '缓存刷新后只更新列表，不重建搜索框');
});

test('权限面板只列四档，危险档在面板内二次确认', () => {
  const sec = view.slice(view.indexOf('private val permissionPresets'), view.indexOf('private fun toastNoPicker('));
  ok(/NativeInlinePanel\.Group\("", rows\)/, sec, '分组名为空，不再画「切换权限」标题行');
  ok(/picked = value == currentPermission/, sec, '当前档位只在预设行用勾表示');
  ok(/PanelConfig\(\s*"",\s*groups = buildPermissionGroups\(\)/, sec, '面板标题与当前值行已去掉');
  no(/权限已切换为/, sec, '切换成功不再弹 Toast');
  ok(/权限切换失败/, sec, '失败仍提示');
  ok(/inlinePanel\.show\(permBtn/, sec, '锚在权限按钮上');
  ok(/showPermissionConfirm\(/, sec, '危险档走面板内确认');
  ok(/commands\.execute/, sec, '切换仍走命令');
});

test('加号面板改内联，能力结果用 updateGroups 补命令行', () => {
  // 目录拉取与过滤拆到 fetchAttachCatalogs / filterAttachGroups，一起构成加号面板接线。
  const m = view.slice(
    view.indexOf('private fun openAttachSheet('),
    view.indexOf('private fun insertSlash('),
  );
  ok(/inlinePanel\.show\(attachBtn/, m, '加号按钮锚点');
  ok(/commands\.list/, m, '仍拉命令目录');
  ok(/inlinePanel\.updateGroups\(/, m, '异步结果只刷新列表');
  no(/sheet\.show\(this, "添加附件/, m, '不再用底部遮罩弹层');
});

test('面板三个入口按钮持有引用作为锚点', () => {
  ok(/attachBtn = roundButton/, view, '加号按钮要有引用');
  ok(/permBtn = roundButton/, view, '权限按钮要有引用');
  ok(/inlinePanel\.show\(modelChip/, view, '模型 chip 作为锚点');
});

test('点输入框时收起面板', () => {
  ok(/input\.setOnFocusChangeListener[\s\S]{0,160}?inlinePanel\.dismiss\(\)/, view, '输入框获得焦点要收面板');
});

test('权限面板：打开时先读宿主当前值，切换后刷新面板内状态', () => {
  const p = view.slice(view.indexOf('private fun parseCurrentPermission('), view.indexOf('private fun toastNoPicker('));
  ok(/commands\.execute[\s\S]{0,200}\/permission"/, p, '读当前值与切换都走 /permission 命令');
  ok(/val query = JSONObject\(\)[\s\S]{0,160}\.put\("line", "\/permission"\)/, p, '打开面板要向宿主查一次当前档位');
  ok(/renderPermissionSheet\(|buildPermissionGroups\(/, p, '查询与切换都走同一个渲染入口，避免状态不同步');
  ok(/inlinePanel\.updateGroups\(|renderPermissionSheet\(/, p, '切换成功后必须刷新面板，不能只弹 toast');
  const parseFn = bodyOf(view, 'private fun parseCurrentPermission(');
  ok(/current preset/, parseFn, '解析宿主 \/permission 无参回包里的 current preset');
});

test('权限面板当前值只读，不与预设行重复勾选', () => {
  const p = view.slice(view.indexOf('private fun applyPermission('), view.indexOf('private fun toastNoPicker('));
  assert.ok(p.length > 0, '要有独立的渲染函数');
  no(/Row\(\s*permissionLabel\(currentPermission\),\s*picked = true/, p,
    '当前值行不再作为第二个 picked 项');
  ok(/renderPermissionSheet\(\)/, p, '切换后同步重画预设行的勾');
  ok(/Toast\.makeText/, p, '切换结果保留 toast 反馈');
});
