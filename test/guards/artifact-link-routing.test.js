// 产物链接分流守卫：文本进查看器、图片进图片查看器、其余走下载确认。
//
// 之前所有非预览的绝对路径都落到 openExternal，而 openExternal 底层是系统
// ACTION_VIEW，只认带 scheme 的 URL。消息里的交付文件是裸路径
// （/Users/.../dsh-pocket-android-arm64.apk），于是点了一律「打不开这个链接」。
// 这条守卫钉住四条出口各自存在，且裸路径不再进 openExternal。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const NATIVE = resolve(ROOT, 'app/src-tauri/android/native');
const CHAT = readFileSync(resolve(NATIVE, 'NativeChatView.kt'), 'utf8');
const SHELL = readFileSync(resolve(NATIVE, 'NativeShell.kt'), 'utf8');
const DRAWER = readFileSync(resolve(NATIVE, 'RightDrawerView.kt'), 'utf8');
const ACTIONS = readFileSync(resolve(NATIVE, 'ShellActions.kt'), 'utf8');

test('分流器把链接分成四档：外链 / 图片 / 文本 / 下载', () => {
  const at = CHAT.indexOf('private fun handleChatLink(');
  assert.ok(at !== -1, 'NativeChatView.kt 必须有 handleChatLink');
  const body = CHAT.slice(at, at + 2000);
  assert.ok(body.includes('shell.openExternal'), '带 scheme 的外链仍然交系统');
  assert.ok(
    body.includes('RightDrawerView.isImage(raw) -> shell.openImageArtifact'),
    '图片必须单独判一档，交图片查看器，而不是文本查看器',
  );
  assert.ok(
    body.includes('RightDrawerView.isPreviewable(raw) -> openFilePath'),
    '文本文件走 App 内文本查看器',
  );
  assert.ok(
    body.includes('shell.confirmDownloadArtifact'),
    '其余文件必须走下载确认，不能落到 openExternal',
  );
  // 判顺序是硬要求：图片要在文本之前，否则 png 会被当文本读成乱码。
  const imgAt = body.indexOf('RightDrawerView.isImage(raw)');
  const txtAt = body.indexOf('RightDrawerView.isPreviewable(raw)');
  assert.ok(imgAt < txtAt, '图片判定必须排在文本判定之前');
});

test('裸绝对路径不再直接交给 openExternal', () => {
  const at = CHAT.indexOf('private fun handleChatLink(');
  const body = CHAT.slice(at, at + 2000);
  // 结尾那条兜底若是 openExternal(raw)，裸路径就又回到「打不开这个链接」。
  const tail = body.slice(body.lastIndexOf('isAbs'));
  assert.ok(
    !/shell\.openExternal\(raw\)/.test(tail),
    '绝对路径分支里不许再出现 openExternal(raw)',
  );
});

test('图片查看器与下载确认弹窗各自存在，且入口在 shell 一处', () => {
  const viewer = readFileSync(resolve(NATIVE, 'ImageViewerDialog.kt'), 'utf8');
  assert.ok(viewer.includes('class ImageViewerDialog'), '必须有图片查看器类');
  assert.ok(
    viewer.includes('BitmapFactory.decodeByteArray'),
    '图片查看器必须真的解码字节，不能只显示占位',
  );
  assert.ok(
    SHELL.includes('ImageViewerDialog(activity, display)'),
    '图片查看器入口收敛在 NativeShell 一处，聊天页与抽屉都经它',
  );
  const dialog = readFileSync(resolve(NATIVE, 'DownloadConfirmDialog.kt'), 'utf8');
  assert.ok(dialog.includes('class DownloadConfirmDialog'), '下载前必须有一次确认弹窗');
  assert.ok(
    SHELL.includes('DownloadConfirmDialog(activity, name, path)'),
    '确认弹窗入口同样收敛在 NativeShell',
  );
});

test('取字节只有一份实现，不许在多个文件里重复', () => {
  // 下载字节的逻辑只该在 NativeShell.fetchImageBytes 一处。
  const chatHasFetch = /fun downloadBytes\(/.test(CHAT);
  assert.ok(!chatHasFetch, 'NativeChatView 不许自己再写一份下载字节实现');
  assert.ok(
    SHELL.includes('private fun fetchImageBytes('),
    '字节下载实现必须在 NativeShell.fetchImageBytes',
  );
});

test('ShellActions 暴露两个新动作，三个入口都经它', () => {
  assert.ok(ACTIONS.includes('fun confirmDownloadArtifact('), '确认下载必须登记到接口');
  assert.ok(ACTIONS.includes('fun openImageArtifact('), '图片查看必须登记到接口');
  // 聊天链接、右侧抽屉、底栏产物行三处都要走图片分支，行为一致。
  assert.ok(CHAT.includes('RightDrawerView.isImage(display)'), '底栏产物行要按图片分流');
  assert.ok(DRAWER.includes('isImage(display)'), '右侧抽屉产物行要按图片分流');
});
