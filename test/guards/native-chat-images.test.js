// 原生聊天页「用户发出的图片」守卫：缩略图渲染、采样解码、大图查看、附件条缩略图。
// 本仓无 JVM，Kotlin 行为靠 MuMu 真机验证；这里钉住结构不被改回「图片：xxx.png」小字。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const chatView = nativeSource();

/** 截出整个函数体：按花括号配对，比 indexOf('\n  }') 抗得住内部嵌套块。 */
function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数：' + signature);
  const open = source.indexOf('{', start + signature.length);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error('函数没有闭合：' + signature);
}

test('addUser 接收图片数据，不再只收文件名', () => {
  // 只传名字时气泡只能画小字；缩略图需要位图与宽高比。
  assert.match(
    chatView,
    /private fun addUser\([\s\S]{0,160}?images: List<ChatAttachment> = emptyList\(\),[\s\S]{0,40}?timeMs: Long\? = null,[\s\S]{0,40}?insertIndex: Int = -1/,
    'addUser 的第二个参数是图片列表，第三个是历史时间戳，第四个是上滑分页插入位置',
  );
  const body = bodyOf(chatView, 'private fun addUser(');
  assert.doesNotMatch(body, /图片：/, '气泡里不得再拼「图片：文件名」小字');
  assert.match(body, /buildUserThumbs\(/, '缩略图由独立函数构建');
  assert.match(bodyOf(chatView, 'private fun buildUserThumbs('), /ImageView\(/, '气泡里要放 ImageView');
});

test('缩略图尺寸与圆角是具名常量', () => {
  assert.match(chatView, /THUMB_MAX_DP = 160f/, '缩略图最大边 160dp 要有具名常量');
  assert.match(chatView, /THUMB_RADIUS_DP = 12f/, '气泡缩略图圆角 12dp');
  assert.match(chatView, /STRIP_THUMB_DP = 40f/, '附件条缩略图 40dp 方形');
  assert.match(chatView, /STRIP_RADIUS_DP = 8f/, '附件条缩略图圆角 8dp');
});

test('缩略图按原图宽高比缩放，不拉伸', () => {
  const body = bodyOf(chatView, 'private fun thumbSize(');
  assert.match(body, /bitmap\.width/, '宽度取自位图');
  assert.match(body, /bitmap\.height/, '高度取自位图');
  assert.match(body, /maxOf\(bitmap\.width, bitmap\.height\)/, '按最长边归一');
  assert.match(
    bodyOf(chatView, 'private fun buildUserThumbs('),
    /scaleType = ImageView\.ScaleType\.FIT_CENTER/,
    'ImageView 不得用会拉伸的默认缩放',
  );
});

test('缩略图用 inSampleSize 采样解码，不在测量阶段解原图', () => {
  const body = bodyOf(chatView, 'private fun decodeThumb(');
  assert.match(body, /inJustDecodeBounds = true/, '先读边界');
  assert.match(body, /inSampleSize = sample/, '按边界算采样倍率再解码');
  // 解码必须在后台线程的读取流程里发生（onPicked 的 Thread），不能挂在 onMeasure/layout 上。
  const readBody = bodyOf(chatView, 'private fun readImage(');
  assert.match(readBody, /decodeThumb\(/, '读图时顺带解好缩略图');
  assert.doesNotMatch(chatView, /override fun onMeasure[\s\S]{0,400}?decodeByteArray/, 'onMeasure 里不许解码');
});

test('附件条是缩略图，不是文件名 chip', () => {
  const body = bodyOf(chatView, 'private fun renderAttachStrip(');
  assert.doesNotMatch(body, /图片：/, '附件条不得拼「图片：」文字');
  assert.doesNotMatch(body, /attachment\.name\.take\(/, '附件条不得再画截断的文件名 chip');
  assert.match(body, /ImageView/, '附件条每张图是一个 ImageView');
  assert.match(body, /STRIP_THUMB_DP/, '附件条用 40dp 方形缩略图');
  assert.match(body, /attachments\.removeAt\(index\)/, '点按仍是移除');
});

test('点缩略图能看大图', () => {
  const body = bodyOf(chatView, 'private fun showImageFull(');
  assert.match(body, /Dialog\(activity\)/, '全屏查看用 Dialog');
  assert.match(body, /MATCH_PARENT, ViewGroup\.LayoutParams\.MATCH_PARENT/, '对话框铺满整屏');
  assert.match(body, /dismiss\(\)/, '点一下关闭');
  const thumbs = bodyOf(chatView, 'private fun buildUserThumbs(');
  assert.match(thumbs, /showImageFull\(/, '缩略图点击接到大图');
});

test('发送后只丢列表引用，不回收气泡正在用的位图', () => {
  // 气泡持有同一批 Bitmap：clearAttachments 里 recycle 会让画面变空白或直接崩。
  const body = bodyOf(chatView, 'private fun clearAttachments(');
  assert.doesNotMatch(body, /recycle\(\)/, '清空附件不得回收位图');
  assert.match(body, /attachments\.clear\(\)/, '只清列表引用');
  const send = bodyOf(chatView, 'private fun send(');
  assert.match(send, /session\.addPending\(requestId, text, images\)/, '发送时把图片快照连 id 交给本地待上屏记录');
});

test('颜色取自 Theme.palette，不写死色值', () => {
  const body = bodyOf(chatView, 'private fun showImageFull(');
  assert.doesNotMatch(body, /0x[0-9A-Fa-f]{8}/, '大图背景不得写死色值');
  assert.match(body, /palette\./, '背景取调色板字段');
});
