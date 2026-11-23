// 模型弹窗三块解耦能力的守卫：紧凑行高 / keywords 高亮 / 组尾积分。
// 每块都钉「有数据才做，没数据走默认」，缺一份不阻塞其它两块。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');
const panel = read('app/src-tauri/android/native/NativeInlinePanel.kt');
const caps = read('lib/agui-capabilities.mjs');

test('无描述的模型行不占 40dp 固定高度，有描述才用双行高度', () => {
  assert.match(panel, /val minH = if \(row\.sub\.isNullOrEmpty\(\)\)/, '行高按 sub 是否为空分支');
  assert.match(panel, /minimumHeight = minH/, 'minimumHeight 用分支后的 minH');
  assert.match(panel, /30f/, '无描述行用更紧凑的高度');
});

test('Row 带 kwGroup 字段，buildRow 按组号给模型名上色，缺规则走全局查询', () => {
  assert.match(panel, /val kwGroup: Int = 0/, 'Row 带默认 0 的 kwGroup，缺失走默认无色');
  assert.match(panel, /val group = if \(row\.kwGroup > 0\)/, '显式 kwGroup 优先');
  assert.match(panel, /ModelDecorations\.groupOf\(row\.label\)/, '没传时查全局高亮规则');
  assert.match(panel, /5686fe|0x5686FE/i, '第 1 组蓝');
  assert.match(panel, /009273|0x009273/i, '第 2 组绿');
  assert.match(panel, /e08a00|0xE08A00/i, '第 3 组橙');
  assert.match(panel, /9e56fe|0x9E56FE/i, '第 4 组紫');
});

test('独立高亮模块：收到 models.list 结果才 adopt，命中取最小组号', () => {
  const deco = read('app/src-tauri/android/native/ModelDecorations.kt');
  assert.match(deco, /fun adopt\(result: JSONObject\)/, '收到结果才喂规则');
  assert.match(deco, /optJSONObject\("keywords"\)/, '从结果读 keywords');
  assert.match(deco, /i \+ 1 < best/, '命中多组取最小组号');
  const cap = read('app/src-tauri/android/native/NativeCapabilities.kt');
  assert.match(cap, /ModelDecorations\.adopt\(result\)/, '能力回包喂给高亮模块');
  assert.match(cap, /"models\.list" ==|== "models\.list"/, '只在 models.list 时喂');
});

test('能力端点读 keywords.json 与积分快照，各自容错', () => {
  assert.match(caps, /keywords\.json/, '从 $DSH_HOME 读关键词规则');
  assert.match(caps, /splitKeywords/, '词表按分隔符切');
  assert.match(caps, /creditsFromSnapshot/, '积分由快照折叠');
  assert.match(caps, /catch/, '读失败吞掉，不影响模型列表');
});

test('models.list 结果带 keywords/credits，积分写进各分组供组尾显示', () => {
  assert.match(caps, /result\.keywords/, '结果带关键词规则');
  assert.match(caps, /result\.credits/, '结果带积分');
  assert.match(caps, /g\.credits = creditsText/, '积分写进分组，组尾才显示');
});
