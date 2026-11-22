// 排队消息坞的接线守卫：端点路径跨 Node / Kotlin 一处定义，三种操作与轮询不可漏。
// 端点路径写死两份会各自漂移，真机症状就是「坞一直空着，但手机明明发过排队消息」。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const libQueue = readFileSync(resolve(root, 'lib/native/queue.mjs'), 'utf8');
const nativeQueue = readFileSync(resolve(root, 'app/src-tauri/android/native/NativeQueue.kt'), 'utf8');
const dock = readFileSync(resolve(root, 'app/src-tauri/android/native/QueueDockView.kt'), 'utf8');
const chat = readFileSync(resolve(root, 'app/src-tauri/android/native/NativeChatView.kt'), 'utf8');
const proxy = readFileSync(resolve(root, 'lib/proxy.mjs'), 'utf8');

test('排队端点路径 Node 与 Kotlin 同值', () => {
  const jsPath = /NATIVE_QUEUE_PATH = '([^']+)'/.exec(libQueue)?.[1];
  const ktPath = /const val PATH = "([^"]+)"/.exec(nativeQueue)?.[1];
  assert.ok(jsPath, 'Node 侧应定义 NATIVE_QUEUE_PATH');
  assert.equal(ktPath, jsPath, 'Kotlin 侧 PATH 必须与 Node 侧逐字一致');
  assert.equal(jsPath, '/__dsh-pocket/native/queue');
  assert.match(proxy, /pathnameOf\(req\.url\) === NATIVE_QUEUE_PATH/, 'proxy 必须本地短路此端点');
});

test('Kotlin 客户端读快照 + 提交三种操作', () => {
  assert.match(nativeQueue, /fun fetch\(/, '要能拉队列快照');
  assert.match(nativeQueue, /fun update\(/, '要能提交操作');
  assert.match(nativeQueue, /JSONObject\(\)\.put\("kind", kind\)/, 'kind 要原样下发');
  assert.match(nativeQueue, /NativeStreamClient\.hostFor/, '走中继回环口');
});

test('排队坞画页眉与真缩略图，三个动作都接线', () => {
  assert.match(dock, /条排队消息/, '页眉文案与截图一致');
  assert.match(dock, /dataUrl/, '要画真缩略图，不是纯占位');
  assert.match(dock, /Base64\.decode/, 'data URL 要解成位图');
  for (const kind of ['"edit"', '"remove"', '"steer"']) {
    assert.ok(dock.includes('onAction(row.id, ' + kind), '行操作要调 ' + kind);
  }
  assert.match(dock, /isEnabled = running/, '插话只在会话运行时可点');
});

test('NativeChatView 挂载排队坞并定时刷新', () => {
  assert.match(chat, /queueDock = QueueDockView/, '要挂到聊天页');
  assert.match(chat, /root\.addView\(queueDock/, '要加进根布局，否则画不出来');
  assert.match(chat, /NativeQueue\.fetch/, '要拉宿主快照');
  assert.match(chat, /startQueuePoll/, '要起轮询');
  assert.match(chat, /stopQueuePoll/, '关页/换会话要摘轮询');
  assert.match(chat, /loadQueue\(\)/, '发送后要立刻刷新');
});

test('排队坞宽度与圆角对齐输入框：左右 10dp、圆角 18dp', () => {
  const add = /root\.addView\(queueDock,[\s\S]*?\)\)/.exec(chat)?.[0] ?? '';
  assert.match(add, /marginStart = Theme\.dp\(activity, 10f\)/, '左边距要与 composer 的 10dp 一致');
  assert.match(add, /marginEnd = Theme\.dp\(activity, 10f\)/, '右边距要与 composer 的 10dp 一致');
  assert.match(dock, /Theme\.rounded\(palette\.surface2, Theme\.dp\(activity, 18f\)\.toFloat\(\)\)/, '圆角要与输入框的 18dp 一致');
});
