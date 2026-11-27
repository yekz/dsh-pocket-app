import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * 底栏浮窗的子任务层级：数据层下发的 nodes 必须被解析、按父子递归绘制，
 * 折叠态要扛住 3 秒一拍的重建。老数据没有 nodes 时仍平铺 items。
 */
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const panel = readFileSync(
  join(root, 'app', 'src-tauri', 'android', 'native', 'LivePanelView.kt'),
  'utf8',
);

function bodyOf(source, name) {
  const start = source.search(new RegExp(`(?:^|\\n)\\s*(?:private |internal )?fun ${name}\\(`));
  assert.ok(start > 0, `${name} 必须存在`);
  let depth = 0;
  let seenOpen = false;
  for (let i = start; i < source.length; i += 1) {
    if (source[i] === '{') { depth += 1; seenOpen = true; }
    if (source[i] === '}') {
      depth -= 1;
      if (seenOpen && depth === 0) return source.slice(start, i + 1);
    }
  }
  assert.fail(`${name} 没有闭合`);
}

test('快照携带层级节点，任务行带 id / parent / group / progress', () => {
  assert.match(panel, /val nodes: List<LiveTimelineTask> = emptyList\(\)/, 'LiveTimeline 要带 nodes');
  assert.match(panel, /val id: String = ""/, '任务行要带 id 才能按 parent 归组');
  assert.match(panel, /val parent: String = ""/, '任务行要带 parent');
  assert.match(panel, /val group: Boolean = false/, '任务行要区分组与叶子');
  assert.match(panel, /val progress: Float = 0f/, '任务行要带派生进度');
});

test('nodes 解析保留父子、组标记与 done 读数', () => {
  const parse = bodyOf(panel, 'timelineNodesOf');
  assert.match(parse, /optJSONArray\("nodes"\)/, '从 nodes 数组取数');
  assert.match(parse, /str\(item, "parent"\)/, '保留 parent');
  assert.match(parse, /optBoolean\("group", false\)/, '保留组标记');
  assert.match(parse, /optDouble\("progress", 0\.0\)/, '保留派生进度');
  assert.match(parse, /optJSONArray\("done"\)/, '组的行尾百分比也读 done');
});

test('时间线卡按父子递归绘制，老数据退回平铺叶子', () => {
  const card = bodyOf(panel, 'timelineCard');
  assert.match(card, /tl\.nodes\.isNotEmpty\(\)/, '有 nodes 才走层级');
  assert.match(card, /renderTimelineNodes\(/, '层级绘制有专用入口');
  assert.match(card, /tl\.items/, '没有 nodes 时仍用 items 平铺');
  const tree = bodyOf(panel, 'renderTimelineNodes');
  assert.match(tree, /node\.parent != parent/, '只画当前 parent 的子节点');
  assert.match(tree, /renderTimelineNodes\(host, nodes, node\.id, depth \+ 1\)/, '组行继续递归到下一层');
});

test('组行可折叠，折叠态在重建后仍在', () => {
  assert.match(panel, /timelineCollapsed/, '折叠态存在视图字段里');
  const group = bodyOf(panel, 'timelineGroupRow');
  assert.match(group, /timelineCollapsed/, '点组行切换折叠态');
  assert.match(group, /refreshCards\(/, '折叠后重算卡片高度');
  assert.match(group, /rowPercentOf\(/, '组行百分比与叶子同源');
});

test('子行按层级缩进并画连接线', () => {
  const row = bodyOf(panel, 'timelineTreeRow');
  assert.match(row, /dp\(/, '缩进按 dp 算');
  assert.match(row, /p\.lineStrong/, '连接线用统一描边色');
  assert.match(row, /timelineRow\(item\)/, '子行正文复用叶子行，避免两套版式');
});