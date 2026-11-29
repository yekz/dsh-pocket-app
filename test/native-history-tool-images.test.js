// 工具结果的图片引用（先红）：宿主把 read_image 读到的图放在
// tool/result 的 data.message.content 里——一条 text 信封块 + 一条 image 块。
// 历史派生过去只取 text，图片在原生工具行里完全消失；这里钉住引用跟着工具块下发。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { deriveTurns, deriveHistory } from '../lib/native/history.mjs';

const ATTACHMENT = {
  attachmentId: 'sha256:aa',
  mediaType: 'image/png',
  bytes: 1024,
  width: 1080,
  height: 2424,
  name: 'shot.png',
};

/** 宿主的真实结果形状：text 信封 + image 块，都挂在 message.content 里。 */
function imageResultEvent(callId, name = 'read_image') {
  return {
    type: 'tool/result',
    time: 2000,
    data: {
      turn: 1,
      step: 1,
      message: {
        role: 'tool',
        name,
        toolCallId: callId,
        content: [
          { type: 'text', text: '<path>/tmp/shot.png</path>\n<type>image</type>\n<content>\nimage/png image\n</content>' },
          { type: 'image', attachment: ATTACHMENT },
        ],
        isError: false,
      },
      meta: { path: '/tmp/shot.png' },
    },
  };
}

function callEvent(callId, name = 'read_image') {
  return {
    type: 'assistant/message',
    data: {
      message: {
        content: [{ type: 'tool-call', id: callId, name, arguments: '{"file_path":"/tmp/shot.png"}' }],
      },
    },
  };
}

test('read_image 结果里的图片引用挂到同一工具块上', () => {
  const turns = deriveTurns([callEvent('c1'), imageResultEvent('c1')]);
  const block = turns[0].blocks.find((b) => b.name === 'read_image');
  assert.ok(block, '应有一张 read_image 工具块');
  assert.ok(Array.isArray(block.images), '工具块要带 images 引用数组');
  assert.equal(block.images.length, 1, '一张图一条引用');
  assert.equal(block.images[0].attachmentId, 'sha256:aa', '引用带 attachmentId，字节另取');
  assert.equal(block.images[0].mediaType, 'image/png', 'mediaType 原样带给 Kotlin');
  assert.match(block.output, /<type>image<\/type>/, '文本信封仍保留，卡片还能显示路径');
});

test('只有结果没有调用时，新建的工具块也带图片引用', () => {
  const turns = deriveTurns([imageResultEvent('c9')]);
  const block = turns[0].blocks.find((b) => b.name === 'read_image');
  assert.ok(block, '孤立结果也要造卡');
  assert.equal(block.images?.[0]?.attachmentId, 'sha256:aa', '孤立结果的图片不能丢');
});

test('纯文本工具结果不带 images 字段，不凭空造空数组', () => {
  const turns = deriveTurns([
    {
      type: 'tool/result',
      data: {
        turn: 1,
        step: 1,
        message: { name: 'bash', toolCallId: 'c2', content: [{ type: 'text', text: 'ok' }] },
      },
    },
  ]);
  const block = turns[0].blocks[0];
  assert.equal(block.output, 'ok', '正文照旧');
  assert.equal(block.images, undefined, '没有图片就不带这个字段');
});

test('扁平块视图同样带图片引用（与轮次视图同口径）', () => {
  const blocks = deriveHistory([imageResultEvent('c3')]);
  const block = blocks.find((b) => b.kind === 'tool');
  assert.ok(block, '扁平视图也要有工具块');
  assert.equal(block.images?.[0]?.attachmentId, 'sha256:aa', '两处视图口径一致');
});

/** 宿主在 run_code 里调 read_image 的形状：子调用结果和父调用摘要都带同一张图。 */
function subImageEvents() {
  const attachment = { ...ATTACHMENT, attachmentId: 'sha256:sub' };
  return [
    {
      type: 'assistant/message',
      data: {
        message: {
          content: [{
            type: 'tool-call', id: 'root-1', name: 'run_code',
            arguments: '{"code":"inspect(await tools.read_image(...))"}',
          }],
        },
      },
    },
    {
      type: 'tool/ptc-dispatch-start',
      data: {
        rootCallId: 'root-1', parentCallId: 'root-1', subCallId: 'root-1:ptc:1',
        name: 'read_image', arguments: { file_path: '/tmp/sub.png' },
      },
    },
    {
      type: 'tool/ptc-dispatch',
      data: {
        rootCallId: 'root-1', parentCallId: 'root-1', subCallId: 'root-1:ptc:1',
        name: 'read_image',
        content: [
          { type: 'text', text: '<path>/tmp/sub.png</path>\n<type>image</type>' },
          { type: 'image', attachment },
        ],
      },
    },
    {
      type: 'tool/result',
      data: {
        turn: 1,
        step: 1,
        message: {
          role: 'tool', toolCallId: 'root-1',
          content: [{ type: 'image', attachment }, { type: 'text', text: 'done' }],
        },
      },
    },
  ];
}

test('子调用的 image 归到子工具块，父块不重复挂同一张', () => {
  const blocks = deriveTurns(subImageEvents())[0].blocks;
  const sub = blocks.find((b) => b.callId === 'root-1:ptc:1');
  const parent = blocks.find((b) => b.callId === 'root-1' && b.name === 'run_code');
  assert.ok(sub, '子调用块要存在');
  assert.equal(sub.images?.[0]?.attachmentId, 'sha256:sub', '图挂在真正读图的子行');
  assert.ok(parent, '父调用块也要存在');
  assert.equal(parent.images, undefined, '同一张图不再重复挂在父行');
});
