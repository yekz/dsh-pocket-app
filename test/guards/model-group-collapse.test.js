// 模型弹窗渠道折叠守卫：供应商分组必须能点表头展开/收起，并按机器 + 渠道记住状态。
//
// 回归点：
// 1) 面板组件要能表达「这一组收起了」和「用户点了表头」；
// 2) 表头要有可见的箭头，切换后重算面板高度，否则底边会切在文字中间；
// 3) 聊天页要从本机记忆读状态、切换时写回；搜索态临时展开，不污染记忆。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const NATIVE = resolve(ROOT, 'app/src-tauri/android/native');
const read = (name) => readFileSync(resolve(NATIVE, name), 'utf8');
const PANEL = read('NativeInlinePanel.kt');
const CHAT = read('NativeChatView.kt');
const MEMORY = read('NativeModelMemory.kt');

function body(src, marker, next) {
  const at = src.indexOf(marker);
  assert.ok(at !== -1, '缺少 ' + marker);
  const end = next ? src.indexOf(next, at) : -1;
  return src.slice(at, end > at ? end : at + 6000);
}

test('分组配置携带折叠状态与切换回调，默认展开', () => {
  const b = body(PANEL, 'data class Group(');
  assert.match(b, /val collapsed\s*:\s*Boolean\s*=\s*false/, 'Group 必须有默认 false 的 collapsed 字段');
  assert.match(b, /val onToggle\s*:\s*\(\(Boolean\)\s*->\s*Unit\)\?\s*=\s*null/, 'Group 必须有可选的折叠切换回调');
});

test('表头画 Caret 并可点，收起时藏起该组模型行', () => {
  const b = body(PANEL, 'private fun addGroup(', 'private fun buildRow(');
  assert.match(b, /Glyphs\.Caret/, '表头必须画展开/收起箭头');
  assert.match(b, /setExpanded\(/, '箭头必须随折叠状态换朝向');
  assert.match(b, /header\.setOnClickListener/, '表头必须可点');
  assert.match(b, /rowsHost\.visibility\s*=\s*if\s*\(collapsed\)/, '切换必须改模型行容器的可见性');
  assert.match(b, /layoutSheet\(\)/, '切换后必须重算面板高度');
  assert.match(b, /onToggle\?\.invoke\(collapsed\)/, '切换必须回调调用方持久化');
});

test('折叠状态按机器与渠道存本机，默认展开且坏数据安全回退', () => {
  assert.match(MEMORY, /KEY_FOLDS/, '模型记忆必须有独立的折叠状态键');
  assert.match(MEMORY, /fun collapsed\(/, '必须有读折叠状态的方法');
  assert.match(MEMORY, /fun rememberCollapsed\(/, '必须有写折叠状态的方法');
  const readBody = body(MEMORY, 'fun collapsed(');
  assert.match(readBody, /serverId\.isEmpty\(\)\s*\|\|\s*provider\.isEmpty\(\)/, '缺机器 id 或渠道 id 时直接返回展开');
  const writeBody = body(MEMORY, 'fun rememberCollapsed(');
  assert.match(writeBody, /bucket\.remove\(provider\)/, '展开要删掉记录，不能留旧值');
});

test('模型面板读记忆、切换写回，搜索态临时展开不污染记忆', () => {
  const b = body(CHAT, 'private fun buildModelGroups(');
  assert.match(b, /NativeModelMemory\.collapsed\(/, 'buildModelGroups 必须读本机折叠状态');
  assert.match(b, /NativeModelMemory\.rememberCollapsed\(/, 'buildModelGroups 必须在回调里写回折叠状态');
  assert.match(b, /val searchActive\s*=\s*keyword\.isNotEmpty\(\)/, '搜索态要与普通态分开处理');
  assert.match(b, /val collapsed\s*=\s*if\s*\(searchActive\b/, '搜索命中组要临时展开');
  assert.match(b, /onToggle\s*=\s*onFold/, 'Group 必须接上折叠回调');
});
test('Caret 墨迹中心与视图中心重合，两态共用同一包围盒', () => {
  const b = body(read('Glyphs.kt'), 'class Caret(', '两个人：抽屉');
  assert.match(b, /M9 6l6 6-6 6/, '路径必须在 24 网格里以视图中心为墨迹中心');
  assert.match(b, /PathParser\.createPathFromPathData/, '路径必须由 24 网格解析，不写死像素坐标');
  assert.match(b, /postScale\(k, k\)/, '路径必须等比缩放到视图边长');
  assert.match(b, /canvas\.rotate\(if \(expanded\) 90f else 0f, half, half\)/, '旋转轴必须是视图中心');
  assert.ok(!b.includes('half * 0.42'), '不得保留旧的偏心路径坐标');
});

test('表头标题、积分与箭头共用竖向中线', () => {
  const b = body(PANEL, 'private fun addGroup(', 'private fun buildRow(');
  assert.match(b, /gravity = Gravity\.CENTER_VERTICAL/, '表头必须垂直居中');
  assert.match(b, /LinearLayout\.LayoutParams\(0, h, 1f\)/, '标题必须固定表头行高并居中');
  assert.match(b, /gravity = Gravity\.END or Gravity\.CENTER_VERTICAL/, '积分必须与标题同一条中线');
  assert.match(b, /WRAP_CONTENT, h,/, '积分也必须固定表头行高');
});
