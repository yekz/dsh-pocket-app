// 排队坞守卫：缩略图尺寸统一且克制，三个动作按钮视觉大小一致，排队消息不重复上屏。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = new URL('../../', import.meta.url);
const dock = readFileSync(new URL('app/src-tauri/android/native/QueueDockView.kt', root), 'utf8');
const view = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');

test('排队缩略图用统一常量且不超过 32dp', () => {
  assert.match(dock, /QUEUE_THUMB_DP = 32f/, '缩略图 32dp，别再占太多空间');
  assert.match(dock, /QUEUE_BUTTON_DP = 32f/, '按钮点击区与缩略图同尺寸');
  assert.match(dock, /val size = Theme\.dp\(activity, QUEUE_THUMB_DP\)/, '缩略图用常量');
  assert.match(dock, /LAYOUTParams|LayoutParams\(size, size\)/, '缩略图点击区用同一尺寸');
});

test('三个动作按钮用同一工厂、同一图标尺寸', () => {
  const rows = dock.slice(dock.indexOf('private fun buildRow('), dock.indexOf('private fun iconButton('));
  assert.match(rows, /iconButton\("编辑排队消息"/);
  assert.match(rows, /iconButton\("删除排队消息"/);
  assert.match(rows, /iconButton\("插话发送"/);
  assert.doesNotMatch(rows, /actionButton\("删除排队消息"/, '删除不再用文字按钮，避免比图标大一圈');
  for (const g of ['Pencil', 'Close', 'Send']) {
    assert.match(dock, new RegExp('Glyphs\\.' + g + '\\(activity, palette\.muted, QUEUE_ICON_DP\\)'), g + ' 用统一图标尺寸');
  }
});

test('发送时排队消息不重复画进消息流', () => {
  const start = view.indexOf('private fun send(');
  assert.notEqual(start, -1, 'send 入口');
  const send = view.slice(start, start + 1600);
  assert.doesNotMatch(send, /addUser\(/, '发送成功进队列前不能先画本地气泡');
  assert.match(send, /loadQueue\(\)/, '发送后刷新队列坞');
});
