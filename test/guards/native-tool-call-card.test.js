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
  const card = read('ToolCallCard.kt');
  for (const name of ['timeline_tree', 'timeline_tasks', 'timeline_pull', 'timeline_read', 'timeline_reply']) {
    assert.match(card, new RegExp(`"${name}"`), `${name} 要走卡片渲染`);
  }
  assert.match(card, /fun isTimelineTool\(name: String\): Boolean/, '要有工具名判定入口');
  assert.match(card, /lowercase\(Locale\.ROOT\)/, '工具名大小写归一后再比');
});

test('卡片数据从结果与参数两处取，结果优先', () => {
  const card = read('ToolCallCard.kt');
  assert.match(card, /val view = outObj\?\.optJSONObject\("view"\)/, '读结果的 view 投影');
  assert.match(card, /tasksOf\(view\?\.optJSONArray\("trees"\), activeId\)/, '先读 view.trees');
  assert.match(card, /tasksOf\(outObj\?\.optJSONArray\("tasks"\), activeId\)/, '再读结果顶层 tasks');
  assert.match(card, /tasksOf\(argObj\?\.optJSONArray\("tasks"\), activeId\)/, '最后退回调用参数');
  assert.match(card, /if \(activeId\.isNotEmpty\(\) && str\(tree, "id"\) != activeId\) continue/, '只取活动树');
  assert.match(card, /str\(o, "details"\)\.ifEmpty \{ str\(o, "description"\) \}/, '详情优先于描述');
});

test('更新任务树的数组参数也能解析，命中工具名就出卡', () => {
  const card = read('ToolCallCard.kt');
  assert.match(card, /tasksFromArray\(args\)/, '参数包成数组时也能取到任务');
  assert.match(card, /tasksFromArray\(output\)/, '结果包成数组时也能取到任务');
  assert.match(card, /str\(outObj, "tree"\)/, '结果里的 tree 也能当卡头');
  assert.match(card, /ToolCallCardData\(heading, summary, tasks\.values\.toList\(\), true, ToolCardKind\.TIMELINE, treeId,\s*overall = overallProgressOf\(output\)\)/,
    '命中工具名就画任务树卡，卡头取全树整体进度');
  assert.match(card, /balanced\(trimmed, '\{', '\}'\)/, '带前后说明的 JSON 段也能读');
});

test('子代理工具清单与行提取共用同一张卡', () => {
  const card = read('ToolCallCard.kt');
  for (const name of ['subagent', 'subagent_fork', 'omd_delegate', 'list_agents', 'wait_agent', 'list_subagent_models']) {
    assert.match(card, new RegExp(`"${name}"`), `${name} 要走卡片渲染`);
  }
  assert.match(card, /fun isSubagentTool\(name: String\): Boolean/, '要有子代理工具判定入口');
  assert.match(card, /private fun parseSubagent\(args: String, output: String, fallbackTitle: String\)/, '子代理有独立取数');
  for (const key of ['agents', 'members', 'subagents', 'rows', 'models', 'tools', 'tasks']) {
    assert.ok(card.includes(`"${key}"`), `结果里的 ${key} 数组要能取到代理行`);
  }
  assert.match(card, /str\(o, "name"\)\.ifEmpty \{ str\(o, "model"\) \}/, '代理名优先取 name，再取 model');
  assert.match(card, /val agentLine = Regex\(/, '文本清单按行拆，不只取第一行');
  assert.match(card, /state\.contains\("running"\) \|\| state\.contains\("active"\)/, '文本状态映射到进行中点');
  assert.match(card, /raw\.contains\("running"\) \|\| raw\.contains\("active"\)/, '运行中状态映射到进行中点');
  assert.match(card, /ToolCallCardData\(fallbackTitle, summary, list, true, ToolCardKind\.SUBAGENT\)/, '命中子代理工具就出子代理卡');
});

test('目标工具也画成同一张卡', () => {
  const card = read('ToolCallCard.kt');
  for (const name of ['create_goal', 'get_goal', 'update_goal']) {
    assert.match(card, new RegExp(`"${name}"`), `${name} 要走卡片渲染`);
  }
  assert.match(card, /fun isGoalTool\(name: String\): Boolean/, '要有目标工具判定入口');
  assert.match(card, /private fun parseGoal\(args: String, output: String, fallbackTitle: String\)/, '目标有独立取数');
  assert.match(card, /str\(source, "objective"\)/, '目标正文作标题');
  assert.match(card, /phase\.contains\("complete"\) \|\| phase\.contains\("done"\)/, '完成态映射到完成点');
  const view = read('NativeChatView.kt');
  assert.match(view, /ToolCallCard\.isGoalTool\(name\)/, '统一入口要认目标工具');
  assert.match(view, /parse\(args, output, label, subagentTool, goalTool, deliverTool, createTree, jobTool, messageTool, ptyTool\)/, '目标走对应解析');
});

test('交付文件工具也画成同一张卡', () => {
  const card = read('ToolCallCard.kt');
  assert.match(card, /DELIVER_TOOLS = setOf\("present"\)/, 'present 走卡片渲染');
  assert.match(card, /fun isDeliverTool\(name: String\): Boolean/, '要有交付工具判定入口');
  assert.match(card, /private fun parseDeliver\(args: String, output: String, fallbackTitle: String\)/, '交付有独立取数');
  assert.match(card, /optJSONArray\("files"\)/, '从 files 数组取文件');
  assert.match(card, /str\(file, "path"\)/, '路径作行标题');
  assert.match(card, /str\(file, "description"\)/, '说明作小字');
});

test('后台任务工具也画成同一张卡', () => {
  const card = read('ToolCallCard.kt');
  for (const name of ['job_list', 'job_output', 'job_kill']) {
    assert.match(card, new RegExp(`"${name}"`), `${name} 要走卡片渲染`);
  }
  assert.match(card, /fun isJobTool\(name: String\): Boolean/, '要有后台任务判定入口');
  assert.match(card, /private fun parseJobs\(args: String, output: String, fallbackTitle: String\)/, '后台任务有独立取数');
  assert.match(card, /arrayOf\("jobs", "tasks", "rows", "items"\)/, '从 jobs 等数组取作业');
  assert.match(card, /obj\.optJSONArray\(key\)/, '按数组键取作业');
  assert.match(card, /str\(job, "description"\)/, '作业描述作标题');
  const view = read('NativeChatView.kt');
  assert.match(view, /ToolCallCard\.isJobTool\(name\)/, '统一入口要认后台任务工具');
});

test('创建树只画刚建的那一棵，更新树用树名而不是树 id', () => {
  const card = read('ToolCallCard.kt');
  assert.match(card, /createTree: Boolean = false/, '解析要区分创建树');
  assert.match(card, /= parseTimeline\(args, if \(createTree\) "" else output, fallbackTitle\)/,
    '创建树忽略列全部树的结果');
  assert.match(card, /activeTreeTitle\(view, activeId\.ifEmpty \{ treeId \}\)/, '按树 id 到结果里找树名');
  assert.doesNotMatch(card, /\.ifEmpty \{ treeId \}\.ifEmpty \{ fallbackTitle \}/, '树 id 不当卡头');
  const view = read('NativeChatView.kt');
  assert.match(view, /name\.equals\("timeline_tree", ignoreCase = true\)/, '调用点识别创建树');
});

test('工具卡画成进度百分比与完整任务行，不是只有树 id', () => {
  const card = read('ToolCallCard.kt');
  assert.match(card, /doneX: Int = 0/, '任务行要带 done 分子');
  assert.match(card, /doneTotal: Int = 0/, '任务行要带 done 分母');
  assert.match(card, /val done = o\.optJSONArray\("done"\)/, '从任务数据读 done');
  assert.doesNotMatch(card, /\.ifEmpty \{ treeId \}\.ifEmpty \{ fallbackTitle \}/, '树 id 不能当卡头');
  const view = read('NativeChatView.kt');
  assert.match(view, /text = data\.overall\.ifEmpty \{ progressPercent\(data\.tasks\) \}/,
    '卡头先画全树整体进度，拿不到才按卡片任务行兜底');
  assert.match(view, /task\.rowPercent/, '每行右侧显示百分比');
  assert.match(view, /text = task\.badgeText/, '行尾显示中文状态徽章');
});

test('工具结果入口把时间线与子代理工具接到卡片，不再画原始 JSON', () => {
  const view = read('NativeChatView.kt');
  assert.match(view, /ToolCallCard\.isTimelineTool\(name\)/, '统一入口要认时间线工具');
  assert.match(view, /ToolCallCard\.isSubagentTool\(name\)/, '统一入口也要认子代理工具');
  assert.match(view, /ToolCallCard\.parse\(args, output, label, subagentTool, goalTool, deliverTool, createTree, jobTool, messageTool, ptyTool\)/, '按工具类别走对应解析');
  assert.match(view, /ToolCallCard\.isDeliverTool\(name\)/, '统一入口也要认交付文件工具');
  assert.match(view, /cardData != null -> \{\s*val body = renderToolCallCard\(row, cardData, label\)/,
    '有任务数据时画卡片');
  assert.match(view, /if \(timeline\?\.hasData == true\) row\.timelineData = timeline/, '调用块与结果块分到达时保留数据');
});

test('卡片用浮窗任务卡的圆角描边与状态点，P0/P1 单独标', () => {
  const view = read('NativeChatView.kt');
  assert.match(view, /private fun renderToolCallCard\(row: Row, data: ToolCallCardData, label: String\)/, '要有专用卡片绘制');
  assert.match(view, /Theme\.card\(activity, palette\.inset, Theme\.dp\(activity, IO_CARD_RADIUS_DP\)\.toFloat\(\), palette\.line/, '沿用工具卡圆角描边');
  assert.match(view, /palette\.done/, '完成点用完成色');
  assert.match(view, /"blocked" -> palette\.blocked/, '受阻点用独立红');
  assert.match(view, /"active", "in_progress" -> palette\.clay/, '进行中点用主题色');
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
  assert.match(model, /var timelineData: ToolCallCardData\? = null/, '行要持有解析数据');
});
