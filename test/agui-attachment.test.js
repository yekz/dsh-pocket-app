// AG-UI 图片附件透传：CopilotKit 输入框附的图片以 content-part 形式进 RunAgentInput，
// executor 必须把它透传给宿主 session.prompt（mobile plugin 生产路径），否则图片丢失。
// 宿主 prompt 只接受内联 base64（uploads.js:652-669 inlineUploadedImageBlocks），
// 故 image 块的 data 直接带 base64 字符串。

import test from 'node:test';
import assert from 'node:assert/strict';

import { contentPartsOf } from '../lib/agui.mjs';

test('纯文本消息转成一个 text part', () => {
  const parts = contentPartsOf([{ role: 'user', content: '你好' }], '');
  assert.deepEqual(parts, [{ type: 'text', text: '你好' }]);
});

test('content 数组的 text 与 image part 都保留，image 带 mediaType/data/name', () => {
  const parts = contentPartsOf([{
    role: 'user',
    content: [
      { type: 'text', text: '看这张图' },
      { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=', name: 'a.png' },
    ],
  }], '');
  assert.equal(parts.length, 2);
  assert.deepEqual(parts[0], { type: 'text', text: '看这张图' });
  assert.deepEqual(parts[1], { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=', name: 'a.png' });
});

test('image 缺省 mediaType 归一成 image/png，缺 data 的图片块丢弃', () => {
  const parts = contentPartsOf([{
    role: 'user',
    content: [
      { type: 'image', data: 'AAA' },              // 无 mediaType → 默认 png
      { type: 'image', mediaType: 'image/jpeg' },  // 无 data → 丢弃
    ],
  }], 'fallback');
  assert.deepEqual(parts, [{ type: 'image', mediaType: 'image/png', data: 'AAA' }]);
});

test('没有图片时回退文本走 fallbackText（executor 的 input.text）', () => {
  const parts = contentPartsOf([], '兜底文本');
  assert.deepEqual(parts, [{ type: 'text', text: '兜底文本' }]);
});

test('忽略非 user 消息与非 text/image part', () => {
  const parts = contentPartsOf([
    { role: 'assistant', content: '不该进' },
    { role: 'user', content: [
      { type: 'text', text: '要的' },
      { type: 'audio', data: 'xxx' },
    ] },
  ], '');
  assert.deepEqual(parts, [{ type: 'text', text: '要的' }]);
});
