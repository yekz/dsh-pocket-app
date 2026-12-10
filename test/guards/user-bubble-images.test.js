// 用户气泡图片守卫：电脑发的图在实时帧和历史重画里都要还原成缩略图。
//
// 现象：电脑给模型发「图片 + ?」，APP 只画一个 ?。根因是两条用户消息路径
// 都只取 text，content 里的 image part 全丢。实时帧按引用现取字节；历史回到
// 引用后走同一条还原路径。守卫钉住两条路径都把图片引用交给 addUser。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = readFileSync(resolve(ROOT, 'app/src-tauri/android/native/NativeChatView.kt'), 'utf8');

function bodyOf(signature) {
  const at = SRC.indexOf(signature);
  assert.ok(at !== -1, 'NativeChatView.kt 必须有 ' + signature);
  const end = SRC.indexOf('\n  private fun ', at + signature.length);
  return SRC.slice(at, end > at ? end : at + 2400);
}

test('实时 user/message 提取图片引用并交给 addUser', () => {
  const body = bodyOf('private fun handleUserMessage(');
  assert.match(body, /imageRefsFromContent|userImageRefs/, '实时帧必须从 content 提取图片引用');
  assert.match(body, /addUser\([^)]*refs/, '实时帧必须把图片引用交给 addUser 才能画出缩略图');
});

test('历史 user turn 读 images 引用并交给 addUser', () => {
  const body = bodyOf('private fun buildHistoryTurn(');
  assert.match(body, /optJSONArray\("images"\)/, '历史 user turn 必须读 images 引用');
  assert.match(body, /addUser\([\s\S]*refs = refs/, '历史气泡必须把引用交给 addUser');
});

test('addUser 支持引用形态，按引用现取缩略图并丢弃旧回调', () => {
  const add = bodyOf('private fun addUser(');
  assert.match(add, /refs: List<JSONObject> = emptyList\(\)/, 'addUser 必须支持图片引用参数');
  assert.match(add, /buildUserRefThumbs\(refs\)/, '引用非空时画引用缩略图');
  const refs = bodyOf('private fun buildUserRefThumbs(');
  assert.match(refs, /NativeAttachment\.fetch\(/, '缩略图字节按 attachmentId 现取');
  assert.match(refs, /sessionThumbs\[id\] = thumb/, '解码后的缩略图写入会话缓存复用');
  assert.match(refs, /gen != historyRenderGen|!session\.belongsTo\(sessionId\)/, '跨会话或重画回调必须丢弃');
  assert.match(refs, /sessionThumbView\(/, '引用缩略图与会话图条共用一套视图');
});

test('点击历史用户气泡的图片能打开大图查看器', () => {
  const refs = bodyOf('private fun buildUserRefThumbs(');
  assert.match(refs, /showUserRefImage|showHistoryImage/, '引用缩略图点击必须打开大图查看器');
});

