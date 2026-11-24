// 图片刷新走轻量模式，不为取图片重算整段历史（先红）。
// 真机现象：fetchImages 调 history?limit=1，服务端仍然 deriveTurns 200 条事件 +
// 序列化整段 turns，只为读一个 images 字段。图片清单与分页无关，应单列模式跳过正文派生。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readNative } from '../helpers/native-source.js';

const history = readFileSync(new URL('../../lib/native/history.mjs', import.meta.url), 'utf8');
const stream = readNative('NativeStreamClient.kt');

test('history handler 支持 images 轻量模式', () => {
  assert.match(history, /mode[\s\S]{0,120}images/, '要解析 mode=images 查询参数');
  assert.match(history, /onlyImages|imagesOnly|imagesMode/, '要有图片专属分支，跳过 deriveTurns');
});

test('images 模式不派生轮次', () => {
  // 分支里不能调用 deriveTurns；用切片定位 images 分支后断言。
  const at = history.search(/onlyImages|imagesOnly|imagesMode/);
  assert.ok(at >= 0, '找不到图片模式变量');
  const branch = history.slice(at, at + 900);
  assert.ok(!branch.includes('deriveTurns('), '图片模式不该再跑 deriveTurns，那正是重复开销');
});

test('fetchImages 请求 images 轻量模式', () => {
  assert.match(stream, /mode=images/, 'fetchImages 必须带 mode=images，否则服务端仍走整段派生');
});
