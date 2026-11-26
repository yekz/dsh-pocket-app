// 排队坞守卫：缩略图尺寸统一且克制，三个动作按钮视觉大小一致，排队消息不重复上屏。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';
const root = new URL('../../', import.meta.url);
const dock = readFileSync(new URL('app/src-tauri/android/native/QueueDockView.kt', root), 'utf8');
const view = nativeSource();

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

test('乐观气泡即时上屏，队列坞仍只在发送成功后刷新', () => {
  const start = view.indexOf('private fun send(');
  assert.notEqual(start, -1, 'send 入口');
  const open = view.indexOf('{', start + 'private fun send('.length);
  let depth = 0;
  let end = -1;
  for (let i = open; i < view.length; i += 1) {
    if (view[i] === '{') depth += 1;
    else if (view[i] === '}') {
      depth -= 1;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  assert.notEqual(end, -1, 'send 函数闭合');
  const send = view.slice(start, end);
  const successAt = send.indexOf('} else {');
  assert.notEqual(successAt, -1, 'send 有成功分支');
  assert.match(send.slice(0, successAt), /addUser\(/, '点发送就画气泡，不等服务端帧');
  assert.match(send.slice(0, successAt), /localBubbleViews\[requestId\]/, '按 id 记下气泡，失败时才能撤掉');
  assert.match(send.slice(successAt), /loadQueue\(\)/, '发送成功后刷新队列坞');
});
