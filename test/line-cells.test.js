// 线路行三列文本：lineRow 首次渲染与 updateCard 增量更新必须共用同一份算法。
// 改前增量分支把 `url · 结果` 整串塞进 .line-tail、还把 class 清成 '' / 'bad'
// 丢掉 line-tail 样式，导致探测结果（ms / 不通 · 原因）在界面上被挤没。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineCells } from '../app/src/line-cells.js';

test('探测通 → 延迟列只显示 ms，带 line-tail 类', () => {
  const c = lineCells({ url: 'http://127.0.0.1:3081', ms: 6, ok: true, note: '' }, false);
  assert.equal(c.tailText, '6 ms');
  assert.equal(c.tailClass, 'line-tail');
  assert.equal(c.urlText, 'http://127.0.0.1:3081');
});

test('探测不通带原因 → 结果显示「不通 · 原因」，不混入 URL', () => {
  const c = lineCells({ url: 'http://192.168.1.37:3081', ms: 0, ok: false, note: '网络不可达' }, false);
  assert.equal(c.tailText, '不通 · 网络不可达');
  assert.equal(c.tailClass, 'line-tail bad');
  assert.ok(!c.tailText.includes('192.168.1.37'), '结果列不能把 URL 拼进来');
  assert.equal(c.tailTitle, '网络不可达');
});

test('探测中 → 显示「探测中…」', () => {
  const c = lineCells({ url: 'http://x', ms: 0, ok: false, note: '' }, true);
  assert.equal(c.tailText, '探测中…');
  assert.equal(c.tailClass, 'line-tail');
});

test('不通且无原因 → 只显示「不通」，title 为空', () => {
  const c = lineCells({ url: 'http://x', ms: 0, ok: false, note: '' }, false);
  assert.equal(c.tailText, '不通');
  assert.equal(c.tailClass, 'line-tail bad');
  assert.equal(c.tailTitle, '');
});

test('URL 列的 title 带上失败原因', () => {
  const c = lineCells({ url: 'http://x', ms: 0, ok: false, note: '超时' }, false);
  assert.equal(c.urlTitle, 'http://x · 超时');
});

test('通的时候 URL 列 title 不带多余分隔符', () => {
  const c = lineCells({ url: 'http://x', ms: 3, ok: true, note: '' }, false);
  assert.equal(c.urlTitle, 'http://x');
});
