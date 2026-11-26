// 模型弹窗三块解耦能力的守卫：紧凑行高 / keywords 高亮 / 组尾积分。
// 每块都钉「有数据才做，没数据走默认」，缺一份不阻塞其它两块。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');
const panel = read('app/src-tauri/android/native/NativeInlinePanel.kt');
const caps = read('lib/native/capabilities.mjs');

test('无描述的模型行不占 40dp 固定高度，有描述才用双行高度', () => {
  assert.match(panel, /val minH = if \(row\.sub\.isNullOrEmpty\(\)\)/, '行高按 sub 是否为空分支');
  assert.match(panel, /minimumHeight = minH/, 'minimumHeight 用分支后的 minH');
  assert.match(panel, /30f/, '无描述行用更紧凑的高度');
});

test('模型名高亮显式传给行，命令行不再查模型的全局规则', () => {
  assert.match(panel, /val kwGroup: Int = 0/, 'Row 带默认 0 的 kwGroup，缺失走默认无色');
  assert.doesNotMatch(panel, /ModelDecorations\.groupOf\(row\.label\)/, 'buildRow 不再兜底查模型高亮规则');
  assert.match(panel, /val group = row\.kwGroup/, '只用调用方显式给出的组号');
  const chat = read('app/src-tauri/android/native/NativeChatView.kt');
  const start = chat.indexOf('private fun buildModelGroups(');
  const body = chat.slice(start, chat.indexOf('\n  private fun ', start + 1));
  assert.match(body, /kwGroup = ModelDecorations\.groupOf\(label\)/, '只有模型行显式算组号');
  assert.match(panel, /5686fe|0x5686FE/i, '第 1 组蓝');
  assert.match(panel, /009273|0x009273/i, '第 2 组绿');
  assert.match(panel, /e08a00|0xE08A00/i, '第 3 组橙');
  assert.match(panel, /9e56fe|0x9E56FE/i, '第 4 组紫');
});

test('模型缓存路径也喂高亮规则，冷启动直接开面板不丢颜色', () => {
  const chat = read('app/src-tauri/android/native/NativeChatView.kt');
  const start = chat.indexOf('private fun openModelSheet(');
  const body = chat.slice(start, chat.indexOf('\n  private fun ', start + 1));
  assert.match(body, /ModelDecorations\.adopt\(cached\)/, '读缓存时也要 adopt，冷启不等网络就有颜色');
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

test('models.list 结果带 keywords/credits，积分按渠道写进对应分组供组尾显示', () => {
  assert.match(caps, /result\.keywords/, '结果带关键词规则');
  assert.match(caps, /result\.credits/, '结果带顶层全局积分串');
  assert.match(caps, /creditsForModelGroup/, '按供应商匹配分组，组尾只显示本渠道积分');
  assert.match(caps, /formatCreditTotal/, '每个渠道只回一个合计，不拼账号列表');
  assert.doesNotMatch(caps, /g\.credits = creditsText/, '不许把同一串全局积分写进每个分组');
});

test('模型分组标题用宿主渠道名，不用 provider id', () => {
  const chat = read('app/src-tauri/android/native/NativeChatView.kt');
  const start = chat.indexOf('private fun buildModelGroups(');
  const body = chat.slice(start, chat.indexOf('\n  private fun ', start + 1));
  assert.match(body, /val channelName = group\.optString\("name", ""\)\.ifEmpty \{ provider \}/, '标题优先用宿主 name');
  assert.match(body, /NativeInlinePanel\.Group\(channelName, rows/, '分组标题传渠道名');
});

test('分组标题左侧渠道名与右侧积分都单行，长积分不挤掉渠道名', () => {
  const start = panel.indexOf('private fun addGroup(');
  const body = panel.slice(start, panel.indexOf('private fun buildRow(', start));
  assert.equal((body.match(/maxLines = 1/g) || []).length, 2, '标题两侧都只画一行');
  assert.equal((body.match(/ellipsize =/g) || []).length, 2, '标题两侧超长都省略');
  assert.match(body, /maxWidth/, '积分宽度受限，不能把左侧渠道名挤成零宽');
  assert.match(body, /gravity = Gravity\.END/, '积分靠右');
});
