// 原生任务通知卡间距守卫：标题灰条与副标题/正文共用对齐线，段间距不被改回贴在一起。
// Kotlin 没有 JVM 测试；这里用源码文本钉住 addNoticeCard 的 dp 口径，真机目视见发版门禁。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readNative } from '../helpers/native-source.js';

const chatView = readNative('NativeChatView.kt');
const constants = chatView.slice(
  chatView.indexOf('companion object'), chatView.indexOf('private val palette'),
);

function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `找不到函数：${signature}`);
  const open = source.indexOf('{', start + signature.length);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error(`函数没有闭合：${signature}`);
}

const card = () => bodyOf(chatView, 'private fun addNoticeCard(');

test('通知卡标题灰条竖向内边距收窄到 5dp', () => {
  assert.match(constants, /NOTICE_HEADER_PAD_V_DP\s*=\s*5f/,
    '标题灰条竖向内边距必须是 5dp，不再用 8dp 把一行标题撑空');
  assert.equal((card().match(/NOTICE_HEADER_PAD_V_DP/g) || []).length, 2,
    '上下内边距都要引用同一个常量');
});

test('通知卡标题与副标题/正文共用 22dp 左沿', () => {
  assert.match(card(), /rowView\.setPadding\(\s*0\s*,/,
    '标题行横向 padding 必须为 0，标题才落在 addRow 的 22dp 对齐线上');
  assert.doesNotMatch(card(), /row\.detail\.setPadding\(/,
    '明细区保持 addRow 的 DETAIL_INSET_DP 缩进，不另设左 padding');
  assert.match(constants, /DETAIL_INSET_DP\s*=\s*22f/, 'addRow 的对齐线不能被改掉');
});

test('通知卡副标题与正文之间留 4dp', () => {
  assert.match(constants, /NOTICE_LINE_GAP_DP\s*=\s*4f/, '副标题下边距用 4dp 常量');
  assert.match(card(), /bottomMargin\s*=\s*Theme\.dp\(activity,\s*NOTICE_LINE_GAP_DP\)/,
    '副标题 TextView 必须带下边距，正文才不会贴上来');
});
