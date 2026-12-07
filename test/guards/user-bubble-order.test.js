// 用户气泡顺序守卫：时间+复制行必须在图片缩略图之前。
//
// 用户带图发消息时，addUser 先 addView(bubble)，再 addView(thumb)，最后 addView(meta)。
// 于是「时间 · 复制」落在图片下面。用户要求把复制放在文字消息下面。
// 这条守卫钉住 addUser 中的 addView 顺序：bubble → meta → thumb。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const NATIVE = resolve(ROOT, 'app/src-tauri/android/native/NativeChatView.kt');
const SRC = readFileSync(NATIVE, 'utf8');

test('addUser 的时间+复制行在缩略图之前', () => {
  const at = SRC.indexOf('private fun addUser(');
  assert.ok(at !== -1, 'NativeChatView.kt 必须有 addUser()');
  const end = SRC.indexOf('private fun buildUserThumbs(', at);
  const body = SRC.slice(at, end > at ? end : at + 1200);

  const bubble = body.indexOf('wrap.addView(bubble');
  const meta = body.indexOf('wrap.addView(meta');
  const thumb = body.indexOf('wrap.addView(buildUserThumbs');
  assert.ok(bubble !== -1 && meta !== -1 && thumb !== -1,
    'addUser 必须有文字、meta、缩略图三处 addView');
  assert.ok(meta > bubble && thumb > meta,
    'addView 顺序必须是文字 → meta(时间+复制) → 缩略图，实际为 ' +
      JSON.stringify({ bubble, meta, thumb }));
});
