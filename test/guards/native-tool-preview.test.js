// 工具行：耗时旁边要能看到工具在干什么（命令/路径/查询），消息区左右留白增大。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const chat = () => readNative('NativeChatView.kt');

test('运行中工具行的预览随参数流式刷新', () => {
  const src = chat();
  assert.match(src, /row\.prev\.text = toolPreview\(name, args\)/,
    '参数到达时立即算命令预览');
});

test('工具预览给足宽度，不被耗时挤掉', () => {
  const src = chat();
  // prev 是加权 1f 的可伸缩列，dur 只占自身宽度；保证命令有空间。
  assert.match(src, /rowView\.addView\(prev, LinearLayout\.LayoutParams\(0, Theme\.dp\(activity, ROW_ICON_DP\), 1f\)/,
    '预览列可伸缩');
});

test('消息区左右边距增到 18dp', () => {
  assert.match(chat(), /MSG_PAD_H_DP = 18f/, '边距从 14dp 增到 18dp');
});
