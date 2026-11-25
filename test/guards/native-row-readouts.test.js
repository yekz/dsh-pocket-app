import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * 三处行尾读数守卫（2026-11-24 用户反馈）：
 * 1. 编辑工具的 +N -N 走独立计数列，右侧留给时间；
 * 2. <1s 的耗时不显示；
 * 3. 子代理没工作时浮窗用灰色图标，名称统一中文。
 */
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const native = join(root, 'app', 'src-tauri', 'android', 'native');
const view = readFileSync(join(native, 'NativeChatView.kt'), 'utf8');
const text = readFileSync(join(native, 'ChatToolText.kt'), 'utf8');
const panel = readFileSync(join(native, 'LivePanelView.kt'), 'utf8');

test('编辑工具的增删数走独立列，右侧留给时间', () => {
  assert.match(view, /setDiff\(row\.diffStat, diff\)/, '增删数画在独立计数列上');
  assert.doesNotMatch(view, /setDiff\(row\.(prev|dur), diff\)/, '不再占用文件名或右侧时间列');
});

test('小于 1 秒的耗时不显示', () => {
  assert.match(text, /seconds < 1\.0/, '耗时小于 1 秒时跳过显示');
  assert.match(text, /return ""/, '跳过时返回空串');
});

test('子代理没工作时用灰色状态点', () => {
  assert.match(panel, /if \(member\.running\) "in_progress" else "ready"/,
    '没在跑的子代理用 ready 灰圈，不是 completed 绿点');
});

test('子代理名称统一中文，浮窗与工具卡共用翻译函数', () => {
  const card = readFileSync(join(native, 'ToolCallCard.kt'), 'utf8');
  assert.match(panel, /agentLabel\(member\.label\)/, '浮窗名称走统一翻译');
  assert.match(card, /internal fun agentLabel\(raw: String\): String/, '翻译函数是共用纯函数');
  assert.match(card, /\.let \{ agentLabel\(it\) \}/, '工具卡子代理名也走翻译');
});
