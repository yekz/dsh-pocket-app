// 模型面板守卫：模型名前的品牌图标，与供应商分组标题的底色。
// 图标与抽屉会话行同一份数据（models.list 的 brand/mark → BrandMarks 出图形），
// 分组底色让相邻供应商的模型行不再连成一片。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const panel = readNative('NativeInlinePanel.kt');

/** 取一段函数体，止于下一个同级 `  private fun `。避免断言串到别的函数。 */
function bodyOf(src, marker) {
  const start = src.indexOf(marker);
  assert.ok(start >= 0, `找不到 ${marker}`);
  const end = src.indexOf('\n  private fun ', start + 1);
  return src.slice(start, end < 0 ? undefined : end);
}

test('Row 带 brand/mark 字段，默认 null 时不影响其它面板', () => {
  const row = bodyOf(panel, '  data class Row(');
  assert.match(row, /val brand: String\? = null/, 'Row 带默认 null 的 brand');
  assert.match(row, /val mark: String\? = null/, 'Row 带默认 null 的 mark');
});

test('模型行在名字左侧画品牌图标，认不出的品牌退回首字母方块', () => {
  const body = bodyOf(panel, 'private fun buildRow(');
  assert.match(body, /BrandMark\(activity/, '模型行用 BrandMark 画品牌图形');
  assert.match(body, /hasMark\(\)/, '没有 mark 时不能再留空位');
  assert.match(body, /Theme\.Face\.MONO/, '回退方块用等宽字面，与抽屉一致');
});

test('抽屉与面板的首字母回退取同一套品牌键', () => {
  const body = bodyOf(panel, 'private fun buildRow(');
  assert.match(body, /BrandMarks\.canonical\(/, '回退字母按 BrandMarks 归一化后的键取');
});

test('没有 brand / mark 的行不画图标，技能名不按子串命中模型品牌', () => {
  const body = bodyOf(panel, 'private fun buildRow(');
  assert.match(body, /val hasBrandData = row\.brand != null \|\| row\.mark != null/,
    'brand / mark 同时缺席时要有明确的门');
  assert.match(body, /if \(hasBrandData\) BrandMark\(activity/,
    'BrandMark 构造必须在门内，否则 label 会按子串命中 claude / cohere');
  assert.match(body, /brandMark\?\.takeIf \{ it\.hasMark\(\) \}/,
    '判图标走可空 BrandMark 的安全调用');
});

test('models.list 的 brand/mark 透传进 Row', () => {
  const chat = readNative('NativeChatView.kt');
  const body = bodyOf(chat, 'private fun buildModelGroups(');
  assert.match(body, /optString\("brand"/, '从模型条目读 brand');
  assert.match(body, /optString\("mark"/, '从模型条目读 mark');
  assert.match(body, /brand = /, '把 brand 写进 Row');
  assert.match(body, /mark = /, '把 mark 写进 Row');
});

test('供应商分组标题有圆角底色，且组间留间距', () => {
  const body = bodyOf(panel, 'private fun addGroup(');
  assert.match(body, /background = Theme\.rounded\(/, '分组标题行铺底色');
  assert.match(body, /palette\.clayWash/, '供应商组用主题色淡底，与普通分组区分');
  assert.match(body, /topMargin = Theme\.dp\(activity, [1-9]/, '相邻分组的底色之间留出间距');
});
