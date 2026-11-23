import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * 任务树工具调用的卡片守卫。
 * 判据来自 docs/方案/2026-11-23-Timeline工具接入三界面.md §7：
 * timeline_* 工具调用用浮窗任务/子代理卡的版式画数据，默认展开，不自动折叠。
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const native = join(root, 'app', 'src-tauri', 'android', 'native');

function read(name) {
  const path = join(native, name);
  assert.ok(existsSync(path), `${name} 必须存在：时间线工具调用卡是原生聊天的一部分`);
  return readFileSync(path, 'utf8');
}

test('时间线工具名清单覆盖树/任务/拉取/读取/回复五个工具', () => {
  const card = read('TimelineToolCard.kt');
  for (const name of ['timeline_tree', 'timeline_tasks', 'timeline_pull', 'timeline_read', 'timeline_reply']) {
    assert.match(card, new RegExp(`"${name}"`), `${name} 要走卡片渲染`);
  }
  assert.match(card, /fun isTimelineTool\(name: String\): Boolean/, '要有工具名判定入口');
  assert.match(card, /lowercase\(Locale\.ROOT\)/, '工具名大小写归一后再比');
});

test('卡片数据从结果与参数两处取，结果优先', () => {
  const card = read('TimelineToolCard.kt');
  assert.match(card, /val view = outObj\?\.optJSONObject\("view"\)/, '读结果的 view 投影');
  assert.match(card, /tasksOf\(view\?\.optJSONArray\("trees"\), activeId\)/, '先读 view.trees');
  assert.match(card, /tasksOf\(outObj\?\.optJSONArray\("tasks"\), activeId\)/, '再读结果顶层 tasks');
  assert.match(card, /tasksOf\(argObj\?\.optJSONArray\("tasks"\), activeId\)/, '最后退回调用参数');
  assert.match(card, /if \(activeId\.isNotEmpty\(\) && str\(tree, "id"\) != activeId\) continue/, '只取活动树');
  assert.match(card, /str\(o, "details"\)\.ifEmpty \{ str\(o, "description"\) \}/, '详情优先于描述');
});

test('更新任务树的数组参数也能解析，命中工具名就出卡', () => {
  const card = read('TimelineToolCard.kt');
  assert.match(card, /tasksFromArray\(args\)/, '参数包成数组时也能取到任务');
  assert.match(card, /tasksFromArray\(output\)/, '结果包成数组时也能取到任务');
  assert.match(card, /str\(outObj, "tree"\)/, '结果里的 tree 也能当卡头');
  assert.match(card, /TimelineToolCardData\(heading, summary, tasks\.values\.toList\(\), true\)/,
    '命中工具名就画卡，不再回退到原始 JSON');
  assert.match(card, /balanced\(trimmed, '\{', '\}'\)/, '带前后说明的 JSON 段也能读');
});

test('工具结果入口把时间线工具接到卡片，不再画原始 JSON', () => {
  const view = read('NativeChatView.kt');
  assert.match(view, /TimelineToolCard\.isTimelineTool\(name\)/, '统一入口要认时间线工具');
  assert.match(view, /cardData != null -> renderTimelineToolCard\(row, cardData, label\)/, '有任务数据时画卡片');
  assert.match(view, /if \(timeline\?\.hasData == true\) row\.timelineData = timeline/, '调用块与结果块分到达时保留数据');
});

test('卡片用浮窗任务卡的圆角描边与状态点，P0/P1 单独标', () => {
  const view = read('NativeChatView.kt');
  assert.match(view, /private fun renderTimelineToolCard\(row: Row, data: TimelineToolCardData, label: String\)/, '要有专用卡片绘制');
  assert.match(view, /Theme\.rounded\(palette\.current, Theme\.dp\(activity, IO_CARD_RADIUS_DP\)/, '沿用工具卡圆角描边');
  assert.match(view, /palette\.done/, '完成点用完成色');
  assert.match(view, /"active", "in_progress", "blocked" -> palette\.clay/, '进行中/受阻点用主题色');
  assert.match(view, /task\.priority == "P0" \|\| task\.priority == "P1"/, 'P0/P1 单独标出');
  assert.match(view, /if \(done\) paintFlags = paintFlags or Paint\.STRIKE_THRU_TEXT_FLAG/, '完成项加删除线');
});

test('时间线工具卡默认展开，finishRow 不自动折叠', () => {
  const view = read('NativeChatView.kt');
  assert.match(view, /row\.userOpen = true/, '标记为已展开，收束时不再折回');
  assert.match(view, /row\.detail\.visibility = View\.VISIBLE/, '明细直接可见');
  assert.match(view, /if \(!row\.userOpen\) row\.detail\.visibility = View\.GONE/, '自动折叠只作用于没被手动展开的行');
});

test('流式刷新不把卡片摘要覆盖成原始 JSON', () => {
  const renderer = read('ChatTurnRenderer.kt');
  assert.match(renderer, /row\.timelineData == null\) row\.ioIn/, '有卡片时不重建通用输入块');
  assert.match(renderer, /if \(row\.timelineData != null\) row\.prev\.text = row\.timelineData!!\.summary/, '预览保持卡片摘要');
});

test('Row 状态持有卡片视图与解析数据', () => {
  const model = read('ChatTurnModel.kt');
  assert.match(model, /var toolCard: LinearLayout\? = null/, '行要持有卡片视图，重建时先撤旧的');
  assert.match(model, /var timelineData: TimelineToolCardData\? = null/, '行要持有解析数据');
});
